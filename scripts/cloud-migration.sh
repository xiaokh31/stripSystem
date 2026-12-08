#!/usr/bin/env bash
# PUBLIC-DEPLOY-08 single-writer migration and cutover tooling.
#
# The cutover is a MIGRATION, not a replica: at any moment exactly one host
# accepts writes (docs/adr/0005). Every command is a dry run unless --apply is
# given; dry runs only read state and print what --apply would do.
#
# Office Windows host (Git Bash; use scripts\cloud-migration.cmd from PowerShell):
#   source-preflight [--apply]                       production identity, queue 0, state record
#   source-freeze --role operator|checker [--apply]  stop cloudflared + app, keep postgres, re-check
#   source-export --recipients FILE [--output DIR] [--apply]
#                                                    one encrypted recovery point (07 set format)
# Cloud VM:
#   target-build [--apply]                           build images labelled with this commit
#   target-preflight [--expected-commit SHA] [--set DIR] [--apply]
#                                                    empty data root, disk, no cloudflared, images;
#                                                    --apply creates the one-time receiving key
#   target-import --set DIR [--apply]                decrypt, restore DB + storage, migrate, start
#                                                    (never cloudflared)
#   target-verify [--apply]                          manifest == target, health, read-only smoke;
#                                                    --apply records the rollback baseline
#   rollback-assess                                  did the cloud accept writes? which path?
#   cloud-freeze --role operator|checker [--apply]   rollback: stop cloud cloudflared + app
#   cloud-export --recipients FILE [--output DIR] [--apply]
#                                                    rollback path B: new cloud recovery point
# Office Windows host, rollback:
#   source-rollback-prepare [--apply]                one-time receiving key on Windows
#   source-rollback-import --set DIR [--apply]       restore a NEWER cloud recovery point
#   source-start --confirm-cloud-connector-stopped [--apply]
#                                                    restart the Windows production stack
# Anywhere:
#   cutover-checklist [--file F] [--record N --role R --apply] [--require-complete]
#
# It never changes DNS, Cloudflare or any external system, never runs
# `down -v` and never deletes business data. Failures print one stable line
# CLOUD_OPS_FAILED:<CODE> and exit 1. Runbook: docs/runbooks/cloud-migration-cutover.md
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

R="$CLOUD_OPS_REPO_ROOT"
MIG_STOP_SERVICES="cloudflared nginx web api worker-python redis"
MIG_ALL_SERVICES="postgres redis api web worker-python nginx cloudflared"
MIG_APP_SERVICES="redis api web worker-python nginx"   # target start: never cloudflared
MIG_IMAGES="api web worker-python"
MIG_STARTED_AT="$(date +%s)"

# --- small helpers ---------------------------------------------------------------

mig_dry_run() { echo "MIGRATION_DRY_RUN:$1 (nothing changed; add --apply to execute)"; }

mig_elapsed() { echo "MIGRATION_ELAPSED_SECONDS=$(( $(date +%s) - MIG_STARTED_AT ))"; }

mig_is_windows() {
  case "$(uname -s 2>/dev/null)" in MINGW* | MSYS* | CYGWIN*) return 0 ;; *) return 1 ;; esac
}

mig_utc_stamp() { # epoch -> YYYYmmddTHHMMSSZ
  date -u -d "@$1" +%Y%m%dT%H%M%SZ 2>/dev/null || date -u -r "$1" +%Y%m%dT%H%M%SZ
}

mig_utc_iso() {
  date -u -d "@$1" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u -r "$1" '+%Y-%m-%dT%H:%M:%SZ'
}

# Same explicit rule as scripts/cloud-ops/container/common.sh: Alberta stays on
# UTC-6 from 2026-11-01T06:00:00Z. Earlier instants are written in UTC only, so
# the host's tz data is never consulted.
mig_edmonton_iso() {
  if (( $1 >= 1793512800 )); then
    local shifted=$(( $1 - 21600 ))
    { date -u -d "@$shifted" '+%Y-%m-%dT%H:%M:%S-06:00' 2>/dev/null || date -u -r "$shifted" '+%Y-%m-%dT%H:%M:%S-06:00'; }
  else
    mig_utc_iso "$1"
  fi
}

rec_write() { # file key=value...: small key=value records, never secrets or names
  local file="$1" tmp
  shift
  tmp="$file.tmp.$$"
  (umask 077 && printf '%s\n' "$@" >"$tmp")
  mv "$tmp" "$file"
}

rec_get() { # file key
  [[ -f "$1" ]] || return 0
  ops_env_file_value "$1" "$2"
}

json_get() { # file jq-filter -> value (jq runs in the tools image, not on the host)
  ops_tools -v "$(ops_host_path "$(cd "$(dirname "$1")" && pwd)"):/j:ro" -- \
    /ops/migration-state.sh number "/j/$(basename "$1")" "$2" | tr -d '\r'
}

check_role() {
  case "${1:-}" in
    operator | checker) ;;
    *) ops_fail MIGRATION_ROLE_INVALID "use --role operator or --role checker (a role, never a name)" ;;
  esac
}

abs_path() { # existing path -> absolute
  if [[ -d "$1" ]]; then (cd "$1" && pwd); else printf '%s/%s' "$(cd "$(dirname "$1")" && pwd)" "$(basename "$1")"; fi
}

# --- sides -----------------------------------------------------------------------------
# A side is one complete deployment: the office Windows production stack
# ("source") or the cloud VM stack ("cloud").

side_source() {
  SIDE=source
  SIDE_CODE=SOURCE
  if [[ "${BESTAR_CLOUD_OPS_TEST_MODE:-}" == 1 ]]; then
    echo "CLOUD_OPS_TEST_MODE:ACTIVE (simulated Windows source)" >&2
    SIDE_SUFFIX=migsrc
    SIDE_PROJECT=bestar-migration-source
  else
    SIDE_SUFFIX=local
    SIDE_PROJECT=docker
  fi
  SIDE_VOLUME="${SIDE_PROJECT}_bestar_postgres_data"
  SIDE_STORAGE="$R/storage"
  SIDE_ENV_FILE="$R/.env"
  [[ -f "$SIDE_ENV_FILE" ]] || ops_fail MIGRATION_SOURCE_ENV_FILE_MISSING
  command -v docker >/dev/null 2>&1 || ops_fail CLOUD_COMMAND_DOCKER_MISSING
  docker info >/dev/null 2>&1 || ops_fail CLOUD_DOCKER_UNAVAILABLE
  MIG_WORK="$(ops_setting CLOUD_MIGRATION_WORK_DIR "$HOME/bestar-migration")"
  MIG_WORK="${MIG_WORK%/}"
  [[ "$MIG_WORK" == /* ]] || ops_fail MIGRATION_WORK_DIR_INVALID "must be absolute"
  case "$MIG_WORK/" in "$R/"*) ops_fail MIGRATION_WORK_DIR_INVALID "must be outside the repository" ;; esac
  mkdir -p "$MIG_WORK"
  chmod 0700 "$MIG_WORK" 2>/dev/null || true
  ops_ensure_tools
}

side_cloud() {
  SIDE=cloud
  SIDE_CODE=CLOUD
  command -v docker >/dev/null 2>&1 || ops_fail CLOUD_COMMAND_DOCKER_MISSING
  docker info >/dev/null 2>&1 || ops_fail CLOUD_DOCKER_UNAVAILABLE
  ops_load_env
  ops_check_data_root
  SIDE_SUFFIX=cloud
  SIDE_PROJECT="$CLOUD_PROJECT"
  SIDE_STORAGE="$OPS_DATA_ROOT/storage"
  MIG_WORK="$OPS_DATA_ROOT/migration"
  mkdir -p "$MIG_WORK"
  chmod 0700 "$MIG_WORK"
  ops_ensure_tools
}

side_container() { printf 'bestar_%s_%s' "$(printf '%s' "$1" | tr '-' '_')" "$SIDE_SUFFIX"; }

# The Windows production file list (same as scripts/update-production.ps1).
side_compose() {
  if [[ "$SIDE" == cloud ]]; then
    ops_compose "$@"
    return
  fi
  local files=(
    -f "$(ops_host_path "$R/infra/docker/compose.local.yml")"
    -f "$(ops_host_path "$R/infra/docker/compose.public.yml")"
    -f "$(ops_host_path "$R/infra/docker/compose.cloudflare-tunnel.yml")"
  )
  if [[ "${BESTAR_CLOUD_OPS_TEST_MODE:-}" == 1 ]]; then
    files+=(-f "$(ops_host_path "$R/infra/docker/compose.migration-source-test.yml")")
  fi
  # Windows programs need their own environment (SystemRoot, USERPROFILE), so
  # only the variables that would redirect compose are removed.
  env -u COMPOSE_PROJECT_NAME -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_ENV_FILES \
    docker compose --env-file "$(ops_host_path "$SIDE_ENV_FILE")" "${files[@]}" --profile public-tunnel "$@"
}

side_running() { [[ "$(ops_container_status "$(side_container "$1")")" == running\|* ]]; }
side_healthy() { [[ "$(ops_container_status "$(side_container "$1")")" == running\|healthy\|* ]]; }

side_psql() {
  docker exec -i "$(side_container postgres)" sh -c \
    'psql -X -q -v ON_ERROR_STOP=1 -At -F "	" -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}

side_running_apps() { # names of running ingress/application services
  local service list=""
  for service in $MIG_STOP_SERVICES; do
    side_running "$service" && list="$list $service"
  done
  printf '%s' "${list# }"
}

side_queue_empty() {
  local redis entry op key count
  redis="$(side_container redis)"
  for entry in LLEN:active LLEN:wait LLEN:paused ZCARD:delayed ZCARD:prioritized ZCARD:waiting-children; do
    op="${entry%%:*}"
    key="$CLOUD_QUEUE_PREFIX:${entry#*:}"
    count="$(docker exec "$redis" redis-cli "$op" "$key" 2>/dev/null | tr -d '[:space:]')" \
      || ops_fail "MIGRATION_${SIDE_CODE}_QUEUE_CHECK_FAILED"
    [[ "$count" =~ ^[0-9]+$ ]] || ops_fail "MIGRATION_${SIDE_CODE}_QUEUE_CHECK_FAILED"
    [[ "$count" == 0 ]] || ops_fail "MIGRATION_${SIDE_CODE}_QUEUE_NOT_EMPTY" "state=${entry#*:} count=$count"
  done
}

side_api_migrations() { # migration directory names baked into the api image of this side
  local image
  image="$(docker inspect --format '{{.Config.Image}}' "$(side_container api)" 2>/dev/null || true)"
  if [[ -z "$image" ]]; then
    if [[ "$SIDE" == cloud ]]; then image=bestar_api_cloud:latest; else image="bestar_api_${SIDE_SUFFIX}:latest"; fi
  fi
  docker run --rm --network none --entrypoint sh "$image" -c 'ls -1 /workspace/apps/api/prisma/migrations' 2>/dev/null \
    | tr -d '\r' | grep -E '^[0-9]{14}_' || true
}

# --- state capture ---------------------------------------------------------------------

SQL_TABLES="select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name"
SQL_MIGRATIONS="select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by migration_name"
SQL_LATEST="select c.table_name, c.column_name, coalesce((xpath('/row/m/text()', query_to_xml(format('select extract(epoch from max(%I))::numeric(20,3) as m from public.%I', c.column_name, c.table_name), false, true, '')))[1]::text, '') from information_schema.columns c join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.table_name <> '_prisma_migrations' and c.column_name in ('created_at', 'updated_at', 'occurred_at') and c.data_type like 'timestamp%' order by 1, 2"
SQL_COUNTER="select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) from pg_stat_user_tables where schemaname = 'public'"

capture_state() { # out.json [meta-dir]: fingerprint of the current recovery point
  local out="$1" meta="${2:-}" tmp
  tmp="$(mktemp -d "$MIG_WORK/.state.XXXXXX")"
  side_psql -c "$SQL_TABLES" >"$tmp/tables.tsv" \
    && side_psql -c "$SQL_MIGRATIONS" >"$tmp/migrations.txt" \
    && side_psql -c "$SQL_LATEST" >"$tmp/latest.tsv" \
    && side_psql -c "$SQL_COUNTER" >"$tmp/counter.txt" \
    && side_psql -c "select pg_database_size(current_database())" >"$tmp/dbsize.txt" \
    || { rm -rf "$tmp"; ops_fail "MIGRATION_${SIDE_CODE}_STATE_CAPTURE_FAILED"; }
  if ! ops_tools -v "$(ops_host_path "$tmp"):/in:ro" -v "$(ops_host_path "$SIDE_STORAGE"):/src/storage:ro" \
    -e CAPTURED_EPOCH="$(date -u +%s)" -- /ops/migration-state.sh build >"$out"; then
    rm -rf "$tmp"
    ops_fail "MIGRATION_${SIDE_CODE}_STATE_CAPTURE_FAILED"
  fi
  if [[ -n "$meta" ]]; then
    tr -d '\r' <"$tmp/tables.tsv" >"$meta/tables.tsv"
    tr -d '\r' <"$tmp/migrations.txt" >"$meta/migrations.txt"
  fi
  rm -rf "$tmp"
}

state_tool() { # command files... (all inside MIG_WORK or given dirs) -> runs in the tools image
  local cmd="$1"
  shift
  local args=() mounts=() i=0 path dir
  for path in "$@"; do
    if [[ -e "$path" && "$path" == /* ]]; then
      dir="$(cd "$(dirname "$path")" && pwd)"
      mounts+=(-v "$(ops_host_path "$dir"):/s$i:ro")
      args+=("/s$i/$(basename "$path")")
      i=$((i + 1))
    else
      args+=("$path")
    fi
  done
  ops_tools ${mounts[@]+"${mounts[@]}"} -- /ops/migration-state.sh "$cmd" ${args[@]+"${args[@]}"}
}

state_summary() { state_tool summary "$1" | tr -d '\r'; }

# --- recipients (public keys only) -----------------------------------------------------

check_recipients_file() {
  local file="$1"
  [[ -n "$file" && -f "$file" ]] || ops_fail CLOUD_BACKUP_RECIPIENTS_MISSING
  if grep -q 'AGE-SECRET-KEY-' "$file"; then
    ops_fail CLOUD_BACKUP_PRIVATE_KEY_ON_HOST "the recipients file contains a private key"
  fi
  local valid invalid
  valid="$(tr -d '\r' <"$file" | grep -Ev '^[[:space:]]*(#|$)' | grep -Ec '^age1[0-9a-z]{58,}$' || true)"
  invalid="$(tr -d '\r' <"$file" | grep -Ev '^[[:space:]]*(#|$)' | grep -Ev '^age1[0-9a-z]{58,}$' || true)"
  [[ "$valid" != 0 && -z "$invalid" ]] || ops_fail CLOUD_BACKUP_RECIPIENTS_INVALID
}

# --- source: production identity -------------------------------------------------------

source_identity() { # the running stack is the expected production instance
  local service container labels mount_type mount_name host_files container_files
  for service in $MIG_ALL_SERVICES; do
    container="$(side_container "$service")"
    [[ -n "$(ops_container_status "$container")" ]] \
      || ops_fail MIGRATION_SOURCE_NOT_PRODUCTION "container for $service missing"
    labels="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$container")"
    [[ "$labels" == "$SIDE_PROJECT" ]] || ops_fail MIGRATION_SOURCE_NOT_PRODUCTION "compose project of $service"
  done
  labels="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$(side_container api)")"
  case "$labels" in
    *compose.public.yml*compose.cloudflare-tunnel.yml*) ;;
    *) ops_fail MIGRATION_SOURCE_NOT_PRODUCTION "api was not started with the public + tunnel overlays" ;;
  esac
  mount_type="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}' "$(side_container postgres)")"
  mount_name="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$(side_container postgres)")"
  [[ "$mount_type" == volume && "$mount_name" == "$SIDE_VOLUME" ]] \
    || ops_fail MIGRATION_SOURCE_VOLUME_MISMATCH "expected volume $SIDE_VOLUME"
  [[ -d "$SIDE_STORAGE" ]] || ops_fail MIGRATION_SOURCE_STORAGE_MISSING
  if side_running api; then
    host_files="$(find "$SIDE_STORAGE" -type f | wc -l | tr -d ' ')"
    container_files="$(docker exec "$(side_container api)" sh -c 'find /workspace/storage -type f | wc -l' | tr -d ' \r')"
    [[ "$host_files" == "$container_files" ]] \
      || ops_fail MIGRATION_SOURCE_STORAGE_MISMATCH "the api container does not mount this repository's storage/"
  fi
}

# --- commands: source ------------------------------------------------------------------

cmd_source_preflight() {
  local apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in --apply) apply=true ;; *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;; esac
    shift
  done
  side_source
  source_identity
  local service
  for service in $MIG_ALL_SERVICES; do
    side_healthy "$service" || ops_fail MIGRATION_SOURCE_NOT_RUNNING "$service is not running and healthy"
  done
  side_queue_empty
  local state="$MIG_WORK/source-preflight-state.json"
  capture_state "$state"
  state_summary "$state"
  echo "source_project=$SIDE_PROJECT postgres_volume=$SIDE_VOLUME"
  if [[ "$apply" == true ]]; then
    local now
    now="$(date -u +%s)"
    rec_write "$MIG_WORK/source-preflight.rec" "side=source" "project=$SIDE_PROJECT" \
      "recorded_at_utc=$(mig_utc_iso "$now")" "recorded_at_edmonton=$(mig_edmonton_iso "$now")" \
      "git_commit=$(git -C "$R" rev-parse HEAD 2>/dev/null || echo unknown)"
    echo "recorded: source-preflight.rec"
  else
    rm -f "$state"
  fi
  echo "MIGRATION_SOURCE_PREFLIGHT:PASS"
  mig_elapsed
}

# Freeze one side: ingress first, then the application; PostgreSQL stays up
# for the export. The state is captured twice after a settle delay and must
# not change (no write arrived after the freeze).
freeze_side() { # role apply
  local role="$1" apply="$2" running
  running="$(side_running_apps)"
  if [[ "$apply" != true ]]; then
    echo "would stop: ${running:-nothing (already stopped)}; keep: postgres"
    echo "would record the freeze time and role, then re-check row counts and latest writes"
    mig_dry_run "$SIDE-freeze"
    return 0
  fi
  check_role "$role"
  side_running postgres || ops_fail "MIGRATION_${SIDE_CODE}_POSTGRES_NOT_RUNNING"
  if side_running redis; then
    side_queue_empty
  elif [[ ! -f "$MIG_WORK/$SIDE-freeze.rec" ]]; then
    ops_fail "MIGRATION_${SIDE_CODE}_QUEUE_UNVERIFIED" "redis is stopped and no earlier freeze checked the queue"
  fi
  if [[ -n "$running" ]]; then
    ops_step "stopping $running (postgres keeps running)"
    # shellcheck disable=SC2086
    side_compose stop $MIG_STOP_SERVICES >&2 || ops_fail "MIGRATION_${SIDE_CODE}_STOP_FAILED"
  fi
  running="$(side_running_apps)"
  [[ -z "$running" ]] || ops_fail "MIGRATION_${SIDE_CODE}_NOT_FROZEN" "still running: $running"
  local settle frozen_epoch first="$MIG_WORK/.freeze-first.json" state="$MIG_WORK/$SIDE-freeze-state.json"
  settle="$(ops_setting CLOUD_MIGRATION_FREEZE_SETTLE_SECONDS 5)"
  ops_uint "$settle" MIGRATION_FREEZE_SETTLE_INVALID
  frozen_epoch="$(date -u +%s)"
  sleep "$settle"
  capture_state "$first"
  sleep "$settle"
  capture_state "$state.new"
  state_tool compare "$first" "$state.new" "MIGRATION_${SIDE_CODE}_WRITTEN_AFTER_FREEZE" || { rm -f "$first" "$state.new"; exit 1; }
  rm -f "$first"
  mv "$state.new" "$state"
  rec_write "$MIG_WORK/$SIDE-freeze.rec" "side=$SIDE" "project=$SIDE_PROJECT" "role=$role" \
    "frozen_epoch=$frozen_epoch" "frozen_at_utc=$(mig_utc_iso "$frozen_epoch")" \
    "frozen_at_edmonton=$(mig_edmonton_iso "$frozen_epoch")"
  state_summary "$state"
  echo "frozen_at_edmonton=$(mig_edmonton_iso "$frozen_epoch") role=$role"
  echo "MIGRATION_${SIDE_CODE}_FREEZE:PASS"
}

cmd_source_freeze() {
  local role="" apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in --apply) apply=true ;; --role) role="${2:-}"; shift ;; *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;; esac
    shift
  done
  side_source
  source_identity
  freeze_side "$role" "$apply"
  mig_elapsed
}

# Export one frozen side as a bestar-cloud-backup/v1 set (scripts/cloud-backup.sh
# format: postgres.sql.age, storage.tar.gz.age, manifest.json.age, index.json,
# SHA256SUMS, COMPLETE). The dump and the archive belong to the recorded
# freeze: the state is compared before the dump and after the archive.
export_side() { # recipients output apply
  local recipients="$1" output="$2" apply="$3"
  local freeze_rec="$MIG_WORK/$SIDE-freeze.rec" freeze_state="$MIG_WORK/$SIDE-freeze-state.json"
  [[ -f "$freeze_rec" && -f "$freeze_state" ]] || ops_fail "MIGRATION_${SIDE_CODE}_NOT_FROZEN" "run $SIDE-freeze --apply first"
  local running
  running="$(side_running_apps)"
  [[ -z "$running" ]] || ops_fail "MIGRATION_${SIDE_CODE}_NOT_FROZEN" "running again: $running"
  side_healthy postgres || ops_fail "MIGRATION_${SIDE_CODE}_POSTGRES_NOT_RUNNING"
  check_recipients_file "$recipients"
  recipients="$(abs_path "$recipients")"
  [[ "$output" == /* ]] || ops_fail MIGRATION_OUTPUT_INVALID "must be absolute"
  output="${output%/}"
  case "$output/" in
    "$SIDE_STORAGE/"* | "$R/"*) ops_fail MIGRATION_OUTPUT_INVALID "must be outside storage/ and the repository" ;;
  esac

  local before="$MIG_WORK/.export-before.json"
  capture_state "$before"
  state_tool compare "$freeze_state" "$before" "MIGRATION_${SIDE_CODE}_WRITTEN_AFTER_FREEZE" || { rm -f "$before"; exit 1; }

  local need free min bytes
  min="$(ops_setting CLOUD_MIGRATION_MIN_FREE_MB 1024)"
  ops_uint "$min" MIGRATION_MIN_FREE_MB_INVALID
  bytes="$(json_get "$before" '.databaseBytes + .storage.totalBytes')"
  rm -f "$before"
  need=$(( bytes * 2 / 1048576 + 1 ))
  (( need >= min )) || need="$min"
  local probe="$output"
  while [[ ! -d "$probe" ]]; do probe="$(dirname "$probe")"; done
  free="$(ops_free_mb "$probe")"
  (( free >= need )) || ops_fail "MIGRATION_${SIDE_CODE}_DISK_INSUFFICIENT" "free=${free}MiB required=${need}MiB"

  if [[ "$apply" != true ]]; then
    echo "frozen since $(rec_get "$freeze_rec" frozen_at_edmonton); no write since the freeze"
    echo "would write one encrypted set under the output directory (free=${free}MiB required=${need}MiB)"
    mig_dry_run "$SIDE-export"
    return 0
  fi

  local created_epoch id partial
  mkdir -p "$output"
  created_epoch="$(date -u +%s)"
  id="bestar-backup-$(mig_utc_stamp "$created_epoch")"
  [[ ! -e "$output/$id" ]] || ops_fail CLOUD_BACKUP_ID_EXISTS "$id"
  partial="$output/.partial-$id"
  EXPORT_PARTIAL="$partial"
  trap 'if [[ -n "${EXPORT_PARTIAL:-}" && -d "$EXPORT_PARTIAL" ]]; then ops_tools -v "$(ops_host_path "$(dirname "$EXPORT_PARTIAL")"):/w" -- /ops/migration-data.sh remove "/w/$(basename "$EXPORT_PARTIAL")" >/dev/null 2>&1 || true; fi' EXIT
  mkdir -p "$partial/.meta"
  chmod 0700 "$partial" 2>/dev/null || true

  local mounts=(-v "$(ops_host_path "$partial"):/out" -v "$(ops_host_path "$recipients"):/keys/recipients:ro")
  ops_step "dumping PostgreSQL ($id)"
  set +e
  docker exec "$(side_container postgres)" sh -c \
    'pg_dump --no-owner --no-privileges -U "$POSTGRES_USER" "$POSTGRES_DB"' 2>/dev/null \
    | ops_tools -i "${mounts[@]}" -- /ops/backup-stream.sh postgres.sql --expect-pg-dump >&2
  local status=("${PIPESTATUS[@]}")
  set -e
  [[ "${status[0]}" == 0 ]] || ops_fail CLOUD_BACKUP_POSTGRES_DUMP_FAILED
  [[ "${status[1]}" == 0 ]] || ops_fail CLOUD_BACKUP_POSTGRES_ENCRYPT_FAILED

  # Contract-test hook only: simulate a write between the dump and the archive.
  if [[ "${BESTAR_CLOUD_OPS_TEST_MODE:-}" == 1 && -n "${CLOUD_MIGRATION_TEST_HOOK_AFTER_DUMP:-}" ]]; then
    echo "CLOUD_OPS_TEST_MODE:HOOK_AFTER_DUMP" >&2
    bash -c "$CLOUD_MIGRATION_TEST_HOOK_AFTER_DUMP" >&2
  fi

  ops_step "archiving storage/"
  ops_tools "${mounts[@]}" -v "$(ops_host_path "$SIDE_STORAGE"):/src/storage:ro" -- \
    /ops/backup-storage.sh >&2 || ops_fail CLOUD_BACKUP_STORAGE_FAILED

  local after="$MIG_WORK/.export-after.json"
  capture_state "$after" "$partial/.meta"
  state_tool compare "$freeze_state" "$after" MIGRATION_RECOVERY_POINT_MISMATCH || { rm -f "$after"; exit 1; }
  state_tool inventory-matches "$freeze_state" "$partial/.meta/storage-files.json" MIGRATION_RECOVERY_POINT_MISMATCH \
    || { rm -f "$after"; exit 1; }
  rm -f "$after"

  local pg_version pg_database host_uid="" host_gid="" git_dirty=false
  pg_version="$(side_psql -c 'show server_version' | tr -d '\r')" || ops_fail "MIGRATION_${SIDE_CODE}_STATE_CAPTURE_FAILED"
  pg_database="$(side_psql -c 'select current_database()' | tr -d '\r')" || ops_fail "MIGRATION_${SIDE_CODE}_STATE_CAPTURE_FAILED"
  mig_is_windows || { host_uid="$(id -u)"; host_gid="$(id -g)"; }
  [[ -z "$(git -C "$R" status --porcelain 2>/dev/null)" ]] || git_dirty=true
  ops_tools "${mounts[@]}" \
    -e BACKUP_ID="$id" -e CREATED_EPOCH="$created_epoch" \
    -e GIT_COMMIT="$(git -C "$R" rev-parse HEAD 2>/dev/null || echo unknown)" -e GIT_DIRTY="$git_dirty" \
    -e COMPOSE_PROJECT="$SIDE_PROJECT" -e QUIESCED=true \
    -e PG_SERVER_VERSION="$pg_version" -e PG_DATABASE="$pg_database" \
    -e HOST_UID="$host_uid" -e HOST_GID="$host_gid" -- \
    /ops/backup-finalize.sh >&2 || ops_fail CLOUD_BACKUP_FINALIZE_FAILED

  local leftover
  leftover="$(cd "$partial" && ls -A | grep -Ev '^(postgres\.sql\.age|storage\.tar\.gz\.age|manifest\.json\.age|index\.json|SHA256SUMS|COMPLETE)$' || true)"
  [[ -z "$leftover" ]] || ops_fail CLOUD_BACKUP_PLAINTEXT_LEFT
  mv "$partial" "$output/$id"
  EXPORT_PARTIAL=""
  ops_tools -v "$(ops_host_path "$output/$id"):/set:ro" -- /ops/verify-set.sh /set "$id" >/dev/null \
    || ops_fail CLOUD_BACKUP_VERIFY_FAILED
  local sums
  sums="$(ops_sha256 "$output/$id/SHA256SUMS")"
  rec_write "$MIG_WORK/$SIDE-export.rec" "side=$SIDE" "project=$SIDE_PROJECT" "set_id=$id" \
    "created_epoch=$created_epoch" "created_at_utc=$(mig_utc_iso "$created_epoch")" \
    "created_at_edmonton=$(mig_edmonton_iso "$created_epoch")" "sha256sums_sha256=$sums" \
    "frozen_at_utc=$(rec_get "$freeze_rec" frozen_at_utc)"
  echo "set=$output/$id"
  echo "sha256sums_sha256=$sums (compare this value after copying the set)"
  echo "MIGRATION_${SIDE_CODE}_EXPORT:PASS id=$id"
}

parse_export_args() { # sets EXP_RECIPIENTS EXP_OUTPUT EXP_APPLY
  EXP_RECIPIENTS=""
  EXP_OUTPUT=""
  EXP_APPLY=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --apply) EXP_APPLY=true ;;
      --recipients) EXP_RECIPIENTS="${2:-}"; shift ;;
      --output) EXP_OUTPUT="${2:-}"; shift ;;
      *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;;
    esac
    shift
  done
}

cmd_source_export() {
  parse_export_args "$@"
  side_source
  source_identity
  [[ -n "$EXP_OUTPUT" ]] || EXP_OUTPUT="$MIG_WORK/export"
  export_side "$EXP_RECIPIENTS" "$EXP_OUTPUT" "$EXP_APPLY"
  mig_elapsed
}

# --- commands: cloud target ------------------------------------------------------------

target_check_images() { # expected full commit
  local service image revision
  for service in $MIG_IMAGES; do
    image="bestar_$(printf '%s' "$service" | tr '-' '_')_cloud:latest"
    revision="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image" 2>/dev/null)" \
      || ops_fail MIGRATION_TARGET_IMAGES_MISSING "run target-build --apply"
    [[ "$revision" == "$1" ]] || ops_fail MIGRATION_TARGET_IMAGE_COMMIT_MISMATCH "$service image revision=${revision:-none}"
  done
}

target_preflight_checks() { # expected-commit set-dir(optional)
  local expected="$1" set_dir="$2" head
  head="$(git -C "$R" rev-parse HEAD 2>/dev/null)" || ops_fail CLOUD_GIT_STATUS_FAILED
  if [[ -n "$expected" ]]; then
    expected="$(git -C "$R" rev-parse --verify --quiet "$expected^{commit}" 2>/dev/null)" \
      || ops_fail MIGRATION_TARGET_CHECKOUT_MISMATCH "expected commit is not in this checkout"
    [[ "$expected" == "$head" ]] || ops_fail MIGRATION_TARGET_CHECKOUT_MISMATCH "HEAD is not the expected commit"
  fi
  [[ -z "$(git -C "$R" status --porcelain)" ]] || ops_fail CLOUD_GIT_WORKTREE_DIRTY
  target_check_images "$head"
  TARGET_COMMIT="$head"

  if side_running cloudflared; then
    ops_fail MIGRATION_TARGET_CLOUDFLARED_RUNNING "the cloud tunnel must stay stopped until the import is verified"
  fi

  ops_tools -v "$(ops_host_path "$OPS_DATA_ROOT"):/d:ro" -- /ops/migration-data.sh inspect-target /d >&2 || exit 1

  local min need free set_mb=0
  min="$(ops_setting CLOUD_MIGRATION_TARGET_MIN_FREE_MB 4096)"
  ops_uint "$min" MIGRATION_MIN_FREE_MB_INVALID
  need="$min"
  if [[ -n "$set_dir" ]]; then
    set_mb="$(du -sk "$set_dir" | awk '{print int($1 / 1024) + 1}')"
    # ciphertext + plaintext dump + staging + restored database and storage
    (( set_mb * 6 > need )) && need=$(( set_mb * 6 ))
  fi
  free="$(ops_free_mb "$OPS_DATA_ROOT")"
  (( free >= need )) || ops_fail MIGRATION_TARGET_DISK_INSUFFICIENT "free=${free}MiB required=${need}MiB"
  echo "target commit=$TARGET_COMMIT data_root=initial free=${free}MiB required=${need}MiB"
}

cmd_target_build() {
  local apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in --apply) apply=true ;; *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;; esac
    shift
  done
  # Building needs the root .env (compose renders it) but not the data volume.
  command -v docker >/dev/null 2>&1 || ops_fail CLOUD_COMMAND_DOCKER_MISSING
  docker info >/dev/null 2>&1 || ops_fail CLOUD_DOCKER_UNAVAILABLE
  ops_load_env
  [[ -z "$(git -C "$R" status --porcelain)" ]] || ops_fail CLOUD_GIT_WORKTREE_DIRTY
  if [[ "$apply" != true ]]; then
    echo "would build api, web and worker-python labelled with $(git -C "$R" rev-parse HEAD)"
    mig_dry_run target-build
    return 0
  fi
  ops_compose build $MIG_IMAGES >&2 || ops_fail CLOUD_IMAGE_BUILD_FAILED
  target_check_images "$(git -C "$R" rev-parse HEAD)"
  echo "MIGRATION_TARGET_BUILD:PASS commit=$(git -C "$R" rev-parse HEAD)"
  mig_elapsed
}

cmd_target_preflight() {
  local expected="" set_dir="" apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --apply) apply=true ;;
      --expected-commit) expected="${2:-}"; shift ;;
      --set) set_dir="${2:-}"; shift ;;
      *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;;
    esac
    shift
  done
  side_cloud
  if [[ -n "$set_dir" ]]; then
    [[ -d "$set_dir" ]] || ops_fail CLOUD_RESTORE_BACKUP_MISSING
    set_dir="$(abs_path "$set_dir")"
  fi
  target_preflight_checks "$expected" "$set_dir"
  if [[ "$apply" == true ]]; then
    local recipient
    recipient="$(ops_tools -v "$(ops_host_path "$MIG_WORK"):/m" -- /ops/migration-data.sh keygen /m "$(id -u)" "$(id -g)" | tr -d '\r')" \
      || ops_fail MIGRATION_KEYGEN_FAILED
    echo "MIGRATION_TARGET_RECIPIENT $recipient"
    echo "(public key: add it to the source-export recipients file; the private key stays in the data root until target-verify --apply)"
  else
    if [[ -f "$MIG_WORK/identity" ]]; then echo "receiving key: present"; else echo "receiving key: would be created by --apply"; fi
    mig_dry_run target-preflight
  fi
  echo "MIGRATION_TARGET_PREFLIGHT:PASS"
  mig_elapsed
}

target_remove_work() {
  ops_tools -v "$(ops_host_path "$OPS_DATA_ROOT"):/d" -- \
    /ops/migration-data.sh remove /d/migration/work /d/migration/staging >/dev/null 2>&1 || true
}

cmd_target_import() {
  local set_dir="" apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --apply) apply=true ;;
      --set) set_dir="${2:-}"; shift ;;
      *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;;
    esac
    shift
  done
  side_cloud
  [[ -n "$set_dir" && -d "$set_dir" ]] || ops_fail CLOUD_RESTORE_BACKUP_MISSING
  set_dir="$(abs_path "$set_dir")"
  local set_id
  set_id="$(basename "$set_dir")"
  ops_is_set_id "$set_id" || ops_fail CLOUD_RESTORE_BACKUP_MISSING "not a backup set directory"
  target_preflight_checks "" "$set_dir"
  ops_tools -v "$(ops_host_path "$set_dir"):/set:ro" -- /ops/verify-set.sh /set "$set_id" >&2 || exit 1
  [[ -f "$MIG_WORK/identity" ]] || ops_fail MIGRATION_TARGET_IDENTITY_MISSING "run target-preflight --apply first"
  if [[ "$apply" != true ]]; then
    echo "set $set_id: checksums verified"
    echo "would decrypt and verify the manifest, storage archive and dump, restore PostgreSQL and storage/,"
    echo "apply migrations and start postgres redis api web worker-python nginx (never cloudflared)"
    mig_dry_run target-import
    return 0
  fi

  ops_lock
  trap 'status=$?; target_remove_work; ops_unlock; exit $status' EXIT
  local work="$MIG_WORK/work" staging="$MIG_WORK/staging"
  target_remove_work
  mkdir -p "$work" "$staging"
  chmod 0700 "$work" "$staging"
  verify() { # step
    ops_tools -v "$(ops_host_path "$set_dir"):/set:ro" -v "$(ops_host_path "$MIG_WORK/identity"):/keys/identity:ro" \
      -v "$(ops_host_path "$work"):/work" -v "$(ops_host_path "$staging"):/target" -- \
      /ops/restore-verify.sh "$1" >&2 || exit 1
  }
  verify manifest
  local project
  project="$(json_get "$work/manifest.json" .composeProject)"
  case "$project" in
    docker | "$CLOUD_PROJECT") ;;
    bestar-migration-source) [[ "${BESTAR_CLOUD_OPS_TEST_MODE:-}" == 1 ]] || ops_fail MIGRATION_SET_PROJECT_UNEXPECTED ;;
    *) ops_fail MIGRATION_SET_PROJECT_UNEXPECTED "set from project $project" ;;
  esac
  # The target must know every migration the recovery point has applied.
  local available missing="" name
  available="$(side_api_migrations)"
  while IFS= read -r name; do
    [[ -z "$name" ]] && continue
    grep -qxF -- "$name" <<<"$available" || missing="$missing $name"
  done < <(json_get "$work/manifest.json" '.postgres.migrations[]')
  [[ -z "$missing" ]] || ops_fail MIGRATION_TARGET_MIGRATIONS_BEHIND_SOURCE "update the cloud checkout and run target-build --apply"
  verify storage
  verify dump

  ops_step "restoring PostgreSQL"
  ops_compose up -d --no-build --wait --wait-timeout 300 postgres >&2 || ops_fail MIGRATION_TARGET_STACK_START_FAILED postgres
  ops_wait_postgres_tcp "$(side_container postgres)" || ops_fail MIGRATION_TARGET_STACK_START_FAILED postgres
  [[ -z "$(side_psql -c "select 1 from information_schema.tables where table_schema = 'public' limit 1")" ]] \
    || ops_fail MIGRATION_TARGET_NOT_EMPTY database
  side_psql --single-transaction <"$work/postgres.sql" >/dev/null || ops_fail MIGRATION_TARGET_RESTORE_FAILED
  ops_tools -v "$(ops_host_path "$work"):/w" -- /ops/migration-data.sh remove /w/postgres.sql >/dev/null
  side_psql -c "$SQL_TABLES" >"$work/restored-tables.tsv" || ops_fail MIGRATION_TARGET_STATE_CAPTURE_FAILED
  side_psql -c "$SQL_MIGRATIONS" >"$work/restored-migrations.txt" || ops_fail MIGRATION_TARGET_STATE_CAPTURE_FAILED
  verify compare-db

  ops_step "installing storage/"
  ops_tools -v "$(ops_host_path "$OPS_DATA_ROOT"):/d" -- /ops/migration-data.sh install-storage /d >&2 || exit 1
  ops_tools -v "$(ops_host_path "$OPS_DATA_ROOT"):/d:ro" -v "$(ops_host_path "$work"):/work:ro" -- \
    /ops/migration-data.sh verify-storage /d /work/manifest.json >&2 || exit 1

  ops_step "applying migrations"
  local migrate_log
  if ! migrate_log="$(ops_compose run --rm --no-deps -T api sh -lc 'cd apps/api && ./node_modules/.bin/prisma migrate deploy' 2>&1)"; then
    ops_fail MIGRATION_TARGET_MIGRATE_FAILED "$(grep -oE 'P[0-9]{4}' <<<"$migrate_log" | sed -n 1p)"
  fi
  side_running cloudflared && ops_fail MIGRATION_TARGET_CLOUDFLARED_RUNNING
  ops_step "starting $MIG_APP_SERVICES (cloudflared stays stopped)"
  # shellcheck disable=SC2086
  if ! ops_compose up -d --no-build --wait --wait-timeout "$(ops_setting CLOUD_WAIT_TIMEOUT_SECONDS 600)" $MIG_APP_SERVICES >&2; then
    # shellcheck disable=SC2086
    ops_compose stop api web worker-python nginx >/dev/null 2>&1 || true
    ops_fail MIGRATION_TARGET_STACK_START_FAILED
  fi
  if grep -Eq 'P1000|P3009|P3018|Unhandled|FATAL' <<<"$(docker logs "$(side_container api)" 2>&1)"; then
    ops_fail MIGRATION_TARGET_MIGRATE_FAILED "api startup log"
  fi
  side_psql -c "$SQL_MIGRATIONS" >"$work/after-start-migrations.txt" || ops_fail MIGRATION_TARGET_STATE_CAPTURE_FAILED
  verify migrations-superset

  cp "$work/manifest.json" "$MIG_WORK/import-manifest.json"
  chmod 0600 "$MIG_WORK/import-manifest.json"
  local now
  now="$(date -u +%s)"
  rec_write "$MIG_WORK/import.rec" "set_id=$set_id" "source_project=$project" "target_commit=$TARGET_COMMIT" \
    "imported_at_utc=$(mig_utc_iso "$now")" "imported_at_edmonton=$(mig_edmonton_iso "$now")" \
    "sha256sums_sha256=$(ops_sha256 "$set_dir/SHA256SUMS")"
  ops_tools -v "$(ops_host_path "$MIG_WORK"):/j:ro" -- jq -r \
    '"imported tables=\(.postgres.tables|length) rows=\(.postgres.tables|map(.rows)|add) migrations=\(.postgres.migrations|length) files=\(.storage.fileCount) recovery_point_edmonton=\(.createdAtEdmonton)"' \
    /j/import-manifest.json
  echo "sha256sums_sha256=$(ops_sha256 "$set_dir/SHA256SUMS")"
  echo "MIGRATION_TARGET_IMPORT:PASS id=$set_id"
  mig_elapsed
}

target_smoke() {
  ops_tools --network "${CLOUD_PROJECT}_default" -- bash -c '
    set -uo pipefail
    base=http://nginx:8080
    smoke_fail() { echo "MIGRATION_SMOKE_STEP_FAILED:$1 status=$2" >&2; exit 1; }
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
  ' || ops_fail MIGRATION_TARGET_SMOKE_FAILED
}

cmd_target_verify() {
  local apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in --apply) apply=true ;; *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;; esac
    shift
  done
  side_cloud
  [[ -f "$MIG_WORK/import.rec" && -f "$MIG_WORK/import-manifest.json" ]] \
    || ops_fail MIGRATION_TARGET_IMPORT_MISSING "run target-import --apply first"
  local service
  for service in $MIG_APP_SERVICES postgres; do
    side_healthy "$service" || ops_fail MIGRATION_TARGET_STACK_UNHEALTHY "$service"
  done
  ops_assert_no_runtime_host_ports
  ops_assert_report_template
  local state="$MIG_WORK/verify-state.json"
  capture_state "$state"
  state_tool verify-manifest "$MIG_WORK/import-manifest.json" "$state" || exit 1
  target_smoke
  state_summary "$state"
  if [[ "$apply" == true ]]; then
    side_running cloudflared && ops_fail MIGRATION_TARGET_CLOUDFLARED_RUNNING "the rollback baseline must be recorded before public traffic"
    mv "$state" "$MIG_WORK/baseline-state.json"
    local now
    now="$(date -u +%s)"
    rec_write "$MIG_WORK/baseline.rec" "set_id=$(rec_get "$MIG_WORK/import.rec" set_id)" \
      "recorded_at_utc=$(mig_utc_iso "$now")" "recorded_at_edmonton=$(mig_edmonton_iso "$now")"
    ops_tools -v "$(ops_host_path "$OPS_DATA_ROOT"):/d" -- \
      /ops/migration-data.sh remove /d/migration/identity /d/migration/recipient.txt >/dev/null \
      || ops_fail MIGRATION_TARGET_KEY_REMOVE_FAILED
    echo "rollback baseline recorded; one-time receiving key removed"
  else
    rm -f "$state"
    mig_dry_run "target-verify (baseline not recorded)"
  fi
  echo "MIGRATION_TARGET_VERIFY:PASS"
  mig_elapsed
}

# --- rollback ----------------------------------------------------------------------------

cmd_rollback_assess() {
  [[ $# -eq 0 ]] || ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1"
  side_cloud
  [[ -f "$MIG_WORK/baseline-state.json" ]] || ops_fail MIGRATION_ROLLBACK_BASELINE_MISSING "run target-verify --apply before cutover"
  side_running postgres || ops_fail MIGRATION_CLOUD_POSTGRES_NOT_RUNNING
  local current="$MIG_WORK/.assess-state.json" result
  capture_state "$current"
  result="$(state_tool assess "$MIG_WORK/baseline-state.json" "$current" | tr -d '\r')" || { rm -f "$current"; exit 1; }
  rm -f "$current"
  printf '%s\n' "$result"
  local cmd='scripts/cloud-migration.sh' win='scripts\cloud-migration.cmd'
  if grep -q '^ROLLBACK_ASSESS:CLOUD_WRITES_NONE$' <<<"$result"; then
    cat <<EOF
ROLLBACK_PATH:A_RESTART_WINDOWS
  1. VM:      $cmd cloud-freeze --role operator --apply        (stops the cloud cloudflared first)
  2. Console: the tunnel shows no online connector
  3. Windows: $win source-start --confirm-cloud-connector-stopped --apply
  4. Console: exactly one connector (Windows); run the smoke matrix before business resumes
EOF
  else
    cat <<EOF
ROLLBACK_PATH:B_EXPORT_CLOUD_RECOVERY_POINT
  Do NOT restart Windows on its old data: the cloud has newer records.
  1. VM:      $cmd cloud-freeze --role operator --apply        (stops the cloud cloudflared first)
  2. Console: the tunnel shows no online connector
  3. Windows: $win source-rollback-prepare --apply             (prints a one-time public key)
  4. VM:      $cmd cloud-export --recipients FILE --apply       (FILE holds that public key + the office backup key)
  5. Copy the set to Windows; compare sha256sums_sha256
  6. Windows: $win source-rollback-import --set DIR --apply
  7. Windows: $win source-start --confirm-cloud-connector-stopped --apply
  8. Console: exactly one connector (Windows); run the smoke matrix before business resumes
EOF
  fi
  mig_elapsed
}

cmd_cloud_freeze() {
  local role="" apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in --apply) apply=true ;; --role) role="${2:-}"; shift ;; *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;; esac
    shift
  done
  side_cloud
  freeze_side "$role" "$apply"
  mig_elapsed
}

cmd_cloud_export() {
  parse_export_args "$@"
  side_cloud
  [[ -n "$EXP_OUTPUT" ]] || EXP_OUTPUT="$MIG_WORK/export"
  export_side "$EXP_RECIPIENTS" "$EXP_OUTPUT" "$EXP_APPLY"
  mig_elapsed
}

cmd_source_rollback_prepare() {
  local apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in --apply) apply=true ;; *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;; esac
    shift
  done
  side_source
  local running
  running="$(side_running_apps)"
  [[ -z "$running" ]] || ops_fail MIGRATION_SOURCE_RUNNING "the Windows stack must stay stopped during a rollback: $running"
  mkdir -p "$MIG_WORK/rollback-key"
  if [[ "$apply" != true ]]; then
    mig_dry_run source-rollback-prepare
    return 0
  fi
  local recipient
  recipient="$(ops_tools -v "$(ops_host_path "$MIG_WORK/rollback-key"):/m" -- /ops/migration-data.sh keygen /m | tr -d '\r')" \
    || ops_fail MIGRATION_KEYGEN_FAILED
  echo "MIGRATION_SOURCE_RECIPIENT $recipient"
  echo "MIGRATION_SOURCE_ROLLBACK_PREPARE:PASS"
}

cmd_source_rollback_import() {
  local set_dir="" apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --apply) apply=true ;;
      --set) set_dir="${2:-}"; shift ;;
      *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;;
    esac
    shift
  done
  side_source
  [[ -n "$set_dir" && -d "$set_dir" ]] || ops_fail CLOUD_RESTORE_BACKUP_MISSING
  set_dir="$(abs_path "$set_dir")"
  local set_id identity="$MIG_WORK/rollback-key/identity"
  set_id="$(basename "$set_dir")"
  ops_is_set_id "$set_id" || ops_fail CLOUD_RESTORE_BACKUP_MISSING "not a backup set directory"
  local running
  running="$(side_running_apps)"
  [[ -z "$running" ]] || ops_fail MIGRATION_SOURCE_RUNNING "stop the Windows stack first: $running"
  # Never go back to an older recovery point: the set must be newer than the
  # last export of this Windows host (the cutover).
  local last_export
  last_export="$(rec_get "$MIG_WORK/source-export.rec" created_epoch)"
  [[ -n "$last_export" ]] || ops_fail MIGRATION_ROLLBACK_CUTOVER_RECORD_MISSING "source-export.rec not found in the work directory"
  (( $(ops_id_epoch "$set_id") > last_export )) \
    || ops_fail MIGRATION_ROLLBACK_SET_NOT_NEWER "the set is not newer than the cutover export"
  ops_tools -v "$(ops_host_path "$set_dir"):/set:ro" -- /ops/verify-set.sh /set "$set_id" >&2 || exit 1
  [[ -s "$identity" ]] || ops_fail MIGRATION_SOURCE_IDENTITY_MISSING "run source-rollback-prepare --apply first"
  if [[ "$apply" != true ]]; then
    echo "set $set_id: checksums verified, newer than the cutover export"
    echo "would verify the cloud set, keep the current Windows database dump and storage/ under the work directory,"
    echo "restore the cloud recovery point and compare it with its manifest (the stack stays stopped)"
    mig_dry_run source-rollback-import
    return 0
  fi

  local stamp work staging keep
  stamp="$(mig_utc_stamp "$(date -u +%s)")"
  work="$MIG_WORK/rollback-work"
  staging="$MIG_WORK/rollback-staging"
  keep="$MIG_WORK/pre-rollback-$stamp"
  ROLLBACK_TMP="$MIG_WORK"
  trap 'ops_tools -v "$(ops_host_path "$ROLLBACK_TMP"):/w" -- /ops/migration-data.sh remove /w/rollback-work /w/rollback-staging >/dev/null 2>&1 || true' EXIT
  ops_tools -v "$(ops_host_path "$MIG_WORK"):/w" -- /ops/migration-data.sh remove /w/rollback-work /w/rollback-staging >/dev/null 2>&1 || true
  mkdir -p "$work" "$staging"
  verify() {
    ops_tools -v "$(ops_host_path "$set_dir"):/set:ro" -v "$(ops_host_path "$identity"):/keys/identity:ro" \
      -v "$(ops_host_path "$work"):/work" -v "$(ops_host_path "$staging"):/target" -- \
      /ops/restore-verify.sh "$1" >&2 || exit 1
  }
  verify manifest
  [[ "$(json_get "$work/manifest.json" .composeProject)" == "$CLOUD_PROJECT" ]] \
    || ops_fail MIGRATION_ROLLBACK_SET_NOT_FROM_CLOUD
  local available missing="" name
  available="$(side_api_migrations)"
  while IFS= read -r name; do
    [[ -z "$name" ]] && continue
    grep -qxF -- "$name" <<<"$available" || missing="$missing $name"
  done < <(json_get "$work/manifest.json" '.postgres.migrations[]')
  [[ -z "$missing" ]] || ops_fail MIGRATION_SOURCE_MIGRATIONS_BEHIND_CLOUD "update the Windows checkout and rebuild its images first"
  verify storage
  verify dump

  ops_step "starting postgres only"
  side_compose up -d --no-build --wait --wait-timeout 300 postgres >&2 || ops_fail MIGRATION_SOURCE_STACK_START_FAILED postgres
  ops_wait_postgres_tcp "$(side_container postgres)" || ops_fail MIGRATION_SOURCE_STACK_START_FAILED postgres
  ops_step "keeping the current Windows database and storage/ under the work directory"
  mkdir -p "$keep"
  chmod 0700 "$keep" 2>/dev/null || true
  docker exec "$(side_container postgres)" sh -c \
    'pg_dump --no-owner --no-privileges -U "$POSTGRES_USER" "$POSTGRES_DB"' >"$keep/postgres.sql" \
    || ops_fail MIGRATION_SOURCE_PRE_ROLLBACK_DUMP_FAILED
  grep -q 'PostgreSQL database dump' <<<"$(head -c 4096 "$keep/postgres.sql")" || ops_fail MIGRATION_SOURCE_PRE_ROLLBACK_DUMP_FAILED

  ops_step "restoring the cloud recovery point (one transaction)"
  { printf 'DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n'; cat "$work/postgres.sql"; } \
    | side_psql --single-transaction >/dev/null || ops_fail MIGRATION_SOURCE_RESTORE_FAILED
  ops_tools -v "$(ops_host_path "$work"):/w" -- /ops/migration-data.sh remove /w/postgres.sql >/dev/null
  side_psql -c "$SQL_TABLES" >"$work/restored-tables.tsv" || ops_fail MIGRATION_SOURCE_STATE_CAPTURE_FAILED
  side_psql -c "$SQL_MIGRATIONS" >"$work/restored-migrations.txt" || ops_fail MIGRATION_SOURCE_STATE_CAPTURE_FAILED
  verify compare-db

  mv "$SIDE_STORAGE" "$keep/storage" || ops_fail MIGRATION_SOURCE_STORAGE_SWAP_FAILED
  mv "$staging/storage" "$SIDE_STORAGE" || ops_fail MIGRATION_SOURCE_STORAGE_SWAP_FAILED
  ops_tools -v "$(ops_host_path "$R"):/r:ro" -v "$(ops_host_path "$work"):/work:ro" -- \
    /ops/migration-data.sh verify-storage /r /work/manifest.json >&2 || exit 1
  cp "$work/manifest.json" "$MIG_WORK/rollback-manifest.json"
  local now
  now="$(date -u +%s)"
  rec_write "$MIG_WORK/rollback-import.rec" "set_id=$set_id" \
    "imported_at_utc=$(mig_utc_iso "$now")" "imported_at_edmonton=$(mig_edmonton_iso "$now")" \
    "pre_rollback_copy=$(basename "$keep")"
  echo "previous Windows data kept: $keep (postgres.sql, storage/)"
  echo "MIGRATION_SOURCE_ROLLBACK_IMPORT:PASS id=$set_id"
  mig_elapsed
}

cmd_source_start() {
  local confirmed=false apply=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --apply) apply=true ;;
      --confirm-cloud-connector-stopped) confirmed=true ;;
      *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;;
    esac
    shift
  done
  [[ "$confirmed" == true ]] || ops_fail MIGRATION_CONFIRMATION_REQUIRED \
    "confirm in the Cloudflare console that the cloud connector is offline, then pass --confirm-cloud-connector-stopped"
  side_source
  if [[ "$apply" != true ]]; then
    echo "would start the Windows production stack (compose.local + public + cloudflare-tunnel, --profile public-tunnel)"
    mig_dry_run source-start
    return 0
  fi
  side_compose up -d --no-build --wait --wait-timeout "$(ops_setting CLOUD_WAIT_TIMEOUT_SECONDS 600)" >&2 \
    || ops_fail MIGRATION_SOURCE_STACK_START_FAILED
  local service
  for service in $MIG_ALL_SERVICES; do
    side_healthy "$service" || ops_fail MIGRATION_SOURCE_STACK_START_FAILED "$service"
  done
  echo "MIGRATION_SOURCE_START:PASS"
  mig_elapsed
}

# --- cutover checklist -------------------------------------------------------------------

CHECKLIST_ITEMS=(
  "OFFLINE_QUEUES_EMPTY|Business paused; every web /mobile and native app offline queue shows 0 and has synced to the Windows host"
  "SOURCE_QUEUE_EMPTY|Windows host BullMQ queue is 0 (source-preflight passed)"
  "SOURCE_FROZEN|source-freeze passed; row counts and latest write time unchanged after the freeze"
  "WINDOWS_CLOUDFLARED_STOPPED|Windows cloudflared stopped; the Cloudflare console shows NO online connector for the tunnel"
  "EXPORT_TRANSFERRED|source-export passed; set and manifest copied to the VM; sha256sums_sha256 equal on both hosts"
  "TARGET_IMPORTED_VERIFIED|target-import and target-verify --apply passed"
  "PUBLISHED_ROUTE_NGINX_8080|Cloudflare Published Route points to http://nginx:8080 (the cloud has no port 80 listener)"
  "CLOUD_CONNECTOR_ONLY|Cloud cloudflared started (cloud-production.sh start); the console shows exactly one connector, the cloud one"
  "SMOKE_MATRIX_PASSED|PUBLIC-DEPLOY-10 acceptance matrix smoke passed; only then business resumes"
  "WINDOWS_KEPT_STOPPED|Windows host stays stopped; its data is kept at least 30 days; nobody starts the Windows stack"
)

cmd_cutover_checklist() {
  local file="" record="" role="" apply=false require=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --file) file="${2:-}"; shift ;;
      --record) record="${2:-}"; shift ;;
      --role) role="${2:-}"; shift ;;
      --apply) apply=true ;;
      --require-complete) require=true ;;
      *) ops_fail MIGRATION_ARGUMENT_UNKNOWN "$1" ;;
    esac
    shift
  done
  if [[ -z "$file" ]]; then
    local dir
    dir="$(ops_setting CLOUD_MIGRATION_WORK_DIR "$HOME/bestar-migration")"
    mkdir -p "$dir"
    file="${dir%/}/cutover-checklist.jsonl"
  fi
  local count="${#CHECKLIST_ITEMS[@]}"
  has() { [[ -f "$file" ]] && grep -q "\"item\":$1,\"code\":\"[A-Z0-9_]*\",\"role\":\"$2\"" "$file"; }
  done_item() { has "$1" operator && has "$1" checker; }

  if [[ -n "$record" ]]; then
    [[ "$record" =~ ^[0-9]+$ ]] && (( record >= 1 && record <= count )) || ops_fail MIGRATION_CHECKLIST_ITEM_INVALID
    check_role "$role"
    local i
    for (( i = 1; i < record; i++ )); do
      done_item "$i" || ops_fail MIGRATION_CHECKLIST_ORDER "item $i needs both operator and checker first"
    done
    has "$record" "$role" && ops_fail MIGRATION_CHECKLIST_DUPLICATE "item $record already recorded by $role"
    local entry="${CHECKLIST_ITEMS[$((record - 1))]}" now
    now="$(date -u +%s)"
    if [[ "$apply" != true ]]; then
      echo "would record item $record (${entry%%|*}) for role $role"
      mig_dry_run cutover-checklist
      return 0
    fi
    (umask 077 && printf '{"item":%d,"code":"%s","role":"%s","recordedAtUtc":"%s","recordedAtEdmonton":"%s"}\n' \
      "$record" "${entry%%|*}" "$role" "$(mig_utc_iso "$now")" "$(mig_edmonton_iso "$now")" >>"$file")
    echo "recorded item $record ${entry%%|*} role=$role at $(mig_edmonton_iso "$now")"
  fi

  local i entry complete=0 mark
  echo "Cutover checklist (two-person: operator + checker for every item, in order). File: $file"
  for (( i = 1; i <= count; i++ )); do
    entry="${CHECKLIST_ITEMS[$((i - 1))]}"
    mark="[  ]"
    if done_item "$i"; then
      mark="[OK]"
      complete=$((complete + 1))
    elif has "$i" operator || has "$i" checker; then
      mark="[1/2]"
    fi
    printf '%s %2d %s: %s\n' "$mark" "$i" "${entry%%|*}" "${entry#*|}"
  done
  echo "MIGRATION_CHECKLIST:COMPLETE=$complete/$count"
  if [[ "$require" == true ]] && (( complete != count )); then
    ops_fail MIGRATION_CHECKLIST_INCOMPLETE "$complete/$count"
  fi
  return 0
}

# --- entry ---------------------------------------------------------------------------------

usage() {
  sed -n '2,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 64
}

command_name="${1:-}"
[[ $# -gt 0 ]] && shift
case "$command_name" in
  source-preflight) cmd_source_preflight "$@" ;;
  source-freeze) cmd_source_freeze "$@" ;;
  source-export) cmd_source_export "$@" ;;
  target-build) cmd_target_build "$@" ;;
  target-preflight) cmd_target_preflight "$@" ;;
  target-import) cmd_target_import "$@" ;;
  target-verify) cmd_target_verify "$@" ;;
  rollback-assess) cmd_rollback_assess "$@" ;;
  cloud-freeze) cmd_cloud_freeze "$@" ;;
  cloud-export) cmd_cloud_export "$@" ;;
  source-rollback-prepare) cmd_source_rollback_prepare "$@" ;;
  source-rollback-import) cmd_source_rollback_import "$@" ;;
  source-start) cmd_source_start "$@" ;;
  cutover-checklist) cmd_cutover_checklist "$@" ;;
  *) usage ;;
esac
