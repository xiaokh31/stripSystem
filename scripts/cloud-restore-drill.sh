#!/usr/bin/env bash
# PUBLIC-DEPLOY-07 restore drill. Runs on a machine that holds the backup
# private key (office Mac/PC or a rehearsal host) — never on the cloud VM.
#
#   scripts/cloud-restore-drill.sh --backup DIR/bestar-backup-<UTC> --identity KEYFILE \
#     [--target EMPTY_DIR] [--build] [--keep-target]
#
# Steps: verify set checksums -> decrypt manifest -> decrypt + verify storage
# archive and every file hash -> decrypt + verify dump -> restore into an
# isolated project (bestar-cloud-restore-drill: own containers, networks,
# subnet and data root) -> compare migrations and per-table row counts with
# the manifest -> start the stack, health check and read-only smoke -> clean up.
# It never touches the bestar-cloud project or its data root and refuses a
# non-empty target. Failures print CLOUD_OPS_FAILED:<CODE>.
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

DRILL_PROJECT="bestar-cloud-restore-drill"
DRILL_NGINX_CIDR="10.250.51.10/32"

backup=""
identity=""
target=""
build=false
keep_target=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup) backup="${2%/}"; shift 2 ;;
    --identity) identity="$2"; shift 2 ;;
    --target) target="${2%/}"; shift 2 ;;
    --build) build=true; shift ;;
    --keep-target) keep_target=true; shift ;;
    *) echo "Usage: $0 --backup SET_DIR --identity KEY_FILE [--target EMPTY_DIR] [--build] [--keep-target]" >&2; exit 64 ;;
  esac
done
[[ -n "$backup" && -d "$backup" ]] || ops_fail CLOUD_RESTORE_BACKUP_MISSING
[[ "$backup" == /* ]] || backup="$(cd "$backup" && pwd)"
set_id="$(basename "$backup")"
ops_is_set_id "$set_id" || ops_fail CLOUD_RESTORE_BACKUP_MISSING "not a backup set directory"
[[ -n "$identity" && -s "$identity" ]] || ops_fail CLOUD_RESTORE_IDENTITY_MISSING
ops_require_private_file "$identity" CLOUD_RESTORE_IDENTITY
[[ "$identity" == /* ]] || identity="$(cd "$(dirname "$identity")" && pwd)/$(basename "$identity")"

# --- isolation guards -----------------------------------------------------------
if [[ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$DRILL_PROJECT")" ]]; then
  ops_fail CLOUD_RESTORE_DRILL_PROJECT_IN_USE "a previous drill is still present"
fi

# Resolve the target without creating anything yet, so a refused target never
# leaves a directory behind (for example inside the production data root).
resolve_path() { # absolute path that may not exist yet -> physical path
  local path="$1" suffix=""
  while [[ ! -d "$path" ]]; do
    suffix="/$(basename "$path")$suffix"
    path="$(dirname "$path")"
  done
  printf '%s%s' "$(cd "$path" && pwd -P)" "$suffix"
}
created_target=false
if [[ -z "$target" ]]; then
  target="$(resolve_path "${TMPDIR:-/tmp}")/bestar-restore-drill.$$.$(date +%s)"
else
  [[ "$target" == /* ]] || ops_fail CLOUD_RESTORE_TARGET_INVALID "must be absolute"
  target="$(resolve_path "$target")"
fi

# The production data root (if this checkout has a cloud .env) and every mount
# of the production project's containers are off limits.
protected=""
if [[ -f "$CLOUD_OPS_ENV_FILE" ]]; then
  protected="$(ops_env_value BESTAR_DATA_ROOT)"
fi
production_containers="$(docker ps -aq --filter "label=com.docker.compose.project=$CLOUD_PROJECT")"
if [[ -n "$production_containers" ]]; then
  # shellcheck disable=SC2086
  protected="$protected
$(docker inspect --format '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' $production_containers 2>/dev/null || true)"
fi
while IFS= read -r path; do
  [[ -n "$path" && "$path" == /* ]] || continue
  path="$(resolve_path "${path%/}")"
  case "$target/" in "$path/"*) ops_fail CLOUD_RESTORE_TARGET_IS_PRODUCTION ;; esac
  case "$path/" in "$target/"*) ops_fail CLOUD_RESTORE_TARGET_IS_PRODUCTION ;; esac
done <<<"$protected"

if [[ -e "$target" ]]; then
  [[ -d "$target" && -z "$(ls -A "$target")" ]] || ops_fail CLOUD_RESTORE_TARGET_NOT_EMPTY
else
  mkdir -p "$target"
  created_target=true
fi

ops_ensure_tools
work="$target/work"
env_file="$work/drill.env"

drill_compose() {
  env -i PATH="$PATH" HOME="$HOME" \
    ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
    ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} \
    ${DOCKER_CONFIG:+DOCKER_CONFIG="$DOCKER_CONFIG"} \
    docker compose --env-file "$env_file" \
      -f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.local.yml" \
      -f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.cloudflare-tunnel.yml" \
      -f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.cloud.yml" \
      -f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.cloud-restore-drill.yml" "$@"
}

cleanup() {
  local status=$?
  trap - EXIT
  set +e
  if [[ -f "$env_file" ]]; then
    drill_compose down --remove-orphans >/dev/null 2>&1
  fi
  if [[ "$keep_target" == true ]]; then
    echo "drill target kept: $target" >&2
  else
    # Restored files are owned by container users; remove them from a container,
    # and only the names this drill created.
    ops_tools -v "$(ops_host_path "$target"):/target" -- \
      rm -rf /target/postgres /target/storage /target/work >/dev/null 2>&1
    [[ "$created_target" == true ]] && rmdir "$target" 2>/dev/null
  fi
  exit "$status"
}
trap cleanup EXIT

mkdir -m 0700 "$work"
mkdir -m 0700 "$target/postgres"
rand() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
umask 077
printf 'unused-drill-token\n' >"$work/unused-token"
{
  echo "POSTGRES_PASSWORD=$(rand)"
  echo "JWT_SECRET=$(rand)$(rand)"
  echo "PUBLIC_BASE_URL=https://restore-drill.invalid"
  echo "CORS_ORIGINS=https://restore-drill.invalid"
  echo "TRUSTED_PROXY_MODE=cloudflare-tunnel"
  echo "TRUSTED_PROXY_CIDRS=$DRILL_NGINX_CIDR"
  echo "BESTAR_DATA_ROOT=$target"
  echo "CLOUDFLARE_TUNNEL_TOKEN_FILE=$work/unused-token"
} >"$env_file"
umask 022

verify() { # step
  ops_tools -v "$(ops_host_path "$backup"):/set:ro" -v "$(ops_host_path "$identity"):/keys/identity:ro" \
    -v "$(ops_host_path "$work"):/work" -v "$(ops_host_path "$target"):/target" -- \
    /ops/restore-verify.sh "$1" >&2 || exit 1
}

ops_step "verifying $set_id checksums"
ops_tools -v "$(ops_host_path "$backup"):/set:ro" -- /ops/verify-set.sh /set "$set_id" >&2 || exit 1
verify manifest
verify storage
verify dump

if [[ "$build" == true ]]; then
  drill_compose build api web worker-python >&2 || ops_fail CLOUD_RESTORE_BUILD_FAILED
fi
for image in bestar_api_cloud:latest bestar_web_cloud:latest bestar_worker_python_cloud:latest; do
  docker image inspect "$image" >/dev/null 2>&1 || ops_fail CLOUD_RESTORE_IMAGES_MISSING "run with --build"
done

ops_step "restoring PostgreSQL into the isolated drill project"
drill_compose up -d --no-build --wait --wait-timeout 300 postgres >&2 || ops_fail CLOUD_RESTORE_STACK_UNHEALTHY postgres
ops_wait_postgres_tcp bestar_postgres_drill || ops_fail CLOUD_RESTORE_STACK_UNHEALTHY postgres
drill_psql() {
  docker exec -i bestar_postgres_drill sh -c \
    'psql -X -q -v ON_ERROR_STOP=1 -At -F "	" -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}
[[ -z "$(drill_psql -c "select 1 from information_schema.tables where table_schema = 'public' limit 1")" ]] \
  || ops_fail CLOUD_RESTORE_TARGET_NOT_EMPTY database
drill_psql --single-transaction <"$work/postgres.sql" >/dev/null || ops_fail CLOUD_RESTORE_PSQL_FAILED
ops_tools -v "$(ops_host_path "$work"):/work" -- rm -f /work/postgres.sql

drill_psql -c "select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name" \
  >"$work/restored-tables.tsv" || ops_fail CLOUD_RESTORE_ROW_COUNT_FAILED
drill_psql -c "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by migration_name" \
  >"$work/restored-migrations.txt" || ops_fail CLOUD_RESTORE_ROW_COUNT_FAILED
verify compare-db

ops_step "starting the drill stack"
drill_compose up -d --no-build --wait --wait-timeout 600 redis api web worker-python nginx >&2 \
  || ops_fail CLOUD_RESTORE_STACK_UNHEALTHY
if grep -Eq 'P1000|P3009|P3018|Unhandled|FATAL' <<<"$(docker logs bestar_api_drill 2>&1)"; then
  ops_fail CLOUD_RESTORE_API_STARTUP_ERROR
fi
drill_psql -c "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by migration_name" \
  >"$work/after-start-migrations.txt" || ops_fail CLOUD_RESTORE_ROW_COUNT_FAILED
verify migrations-superset

ops_step "read-only smoke through the drill public listener"
ops_tools --network "${DRILL_PROJECT}_default" -- bash -c '
  set -uo pipefail
  base=http://nginx:8080
  smoke_fail() { echo "CLOUD_RESTORE_SMOKE_STEP_FAILED:$1 status=$2" >&2; exit 1; }
  code="$(curl -s -o /dev/null -w "%{http_code}" "$base/api/health")"
  [[ "$code" == 200 ]] || smoke_fail api-health "$code"
  html="$(curl -sSL "$base/")"
  code="$(curl -s -L -o /dev/null -w "%{http_code}" "$base/")"
  [[ "$code" == 200 ]] || smoke_fail web-home "$code"
  asset="$(grep -oE "/_next/static/[^\"]+" <<<"$html" | head -n 1)"
  [[ -n "$asset" ]] || smoke_fail web-static-reference none
  code="$(curl -s -o /dev/null -w "%{http_code}" "$base$asset")"
  [[ "$code" == 200 ]] || smoke_fail web-static-asset "$code"
  code="$(curl -s -o /dev/null -w "%{http_code}" "$base/api/auth/me")"
  [[ "$code" == 401 ]] || smoke_fail unauthenticated-me "$code"
' || ops_fail CLOUD_RESTORE_SMOKE_FAILED

summary="$(ops_tools -v "$(ops_host_path "$work"):/work:ro" -- jq -r \
  '"tables=\(.postgres.tables|length) rows=\(.postgres.tables|map(.rows)|add) migrations=\(.postgres.migrations|length) files=\(.storage.fileCount) createdAtEdmonton=\(.createdAtEdmonton)"' \
  /work/manifest.json)"
echo "CLOUD_RESTORE_DRILL:PASS backup=$set_id $summary"
