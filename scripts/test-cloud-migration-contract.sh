#!/usr/bin/env bash
# PUBLIC-DEPLOY-08 single-writer migration contract, run on a development machine.
#
#   scripts/test-cloud-migration-contract.sh [--keep]
#
# Two isolated throw-away hosts run next to the development stack:
#   - a simulated office Windows host ("source"): a clean git copy started with
#     the Windows production file list (compose.local + public + cloudflare-tunnel)
#     plus infra/docker/compose.migration-source-test.yml (own project, container,
#     image and network names; offline cloudflared stub);
#   - a simulated cloud VM ("target"): a second clean copy using the cloud
#     profile with temporary data roots (BESTAR_CLOUD_OPS_TEST_MODE=1 adds the
#     07 offline cloudflared stub).
# It drives scripts/cloud-migration.sh through
#   preflight -> freeze -> export -> import -> verify -> checklist
# then every fail-closed case of the Task (section 4), rollback path B (cloud
# has writes: new cloud recovery point restored on Windows, never the old
# snapshot) and rollback path A (no cloud writes: Windows restarted unchanged),
# plus Windows compatibility checks (static, and a simulated Git Bash host).
# Data: seeded roles/permissions, the tracked contract fixture, the local real
# unloading-plan workbook when present, and labelled synthetic boundary rows.
# The development stack, its volume and storage/ are never touched; nothing
# runs `down -v` (the simulated source volume is removed by its exact name).
#
# Evidence: test-results/public-deploy-08/{results.txt,contract.log,timings.txt}
set -euo pipefail

keep=false
for arg in "$@"; do
  case "$arg" in
    --keep) keep=true ;;
    *) echo "Usage: $0 [--keep]" >&2; exit 64 ;;
  esac
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
evidence="$repo_root/test-results/public-deploy-08"
mkdir -p "$evidence"
results="$evidence/results.txt"
log="$evidence/contract.log"
timings="$evidence/timings.txt"
: >"$results"
: >"$log"
: >"$timings"

for tool in docker git jq openssl curl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "CONTRACT_FAILED: $tool is required" >&2; exit 1; }
done
for project in bestar-cloud bestar-migration-source bestar-cloud-restore-drill; do
  if [[ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]]; then
    echo "CONTRACT_FAILED: project $project already has containers on this Docker host" >&2
    exit 1
  fi
done
if docker volume inspect bestar-migration-source_bestar_postgres_data >/dev/null 2>&1; then
  echo "CONTRACT_FAILED: the simulated source volume already exists" >&2
  exit 1
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/bestar-cloud-08.XXXXXX")"
work="$(cd "$work" && pwd -P)"
src="$work/src-repo"         # simulated office Windows host checkout
vm="$work/vm-repo"           # simulated cloud VM checkout
winwork="$work/win-migration" # CLOUD_MIGRATION_WORK_DIR of the Windows host
office="$work/office"        # office backup key pair (private key never on the VM)
inbox="$work/vm-inbox"       # sets copied to the VM
wininbox="$work/win-inbox"   # sets copied to Windows
export BESTAR_CLOUD_OPS_TEST_MODE=1
export CLOUD_MIGRATION_FREEZE_SETTLE_SECONDS=2

OUT=""
contract_completed=false
die() {
  echo "CONTRACT_FAILED: $*" >&2
  [[ -n "$OUT" ]] && printf '%s\n' "$OUT" | tail -n 40 >&2
  exit 1
}
pass() { echo "PASS $*" | tee -a "$results"; }

run() { # name pass|CODE command...
  local name="$1" expected="$2" rc
  shift 2
  echo "### $name" >>"$log"
  set +e
  OUT="$("$@" 2>&1)"
  rc=$?
  set -e
  printf '%s\n' "$OUT" >>"$log"
  if [[ "$expected" == pass ]]; then
    (( rc == 0 )) || die "$name expected success (rc=$rc)"
    pass "$name"
  else
    (( rc != 0 )) || die "$name expected $expected but it succeeded"
    grep -Eq "CLOUD_OPS_FAILED:${expected}( |$)" <<<"$OUT" || die "$name expected CLOUD_OPS_FAILED:$expected"
    pass "$name -> $expected"
  fi
}
expect_out() { grep -q -- "$2" <<<"$OUT" || die "$1: output lacks $2"; }

phase_start=0
phase() { phase_start="$(date +%s)"; echo "== $1" >&2; }
phase_end() { echo "$1 seconds=$(( $(date +%s) - phase_start ))" | tee -a "$timings" >>"$results"; }

mig_src() { env CLOUD_MIGRATION_WORK_DIR="$winwork" "$src/scripts/cloud-migration.sh" "$@"; }
mig_vm() { "$vm/scripts/cloud-migration.sh" "$@"; }
ops_vm() { "$vm/scripts/cloud-production.sh" "$@"; }
lib_compose() { bash -c 'source "$1/scripts/cloud-ops/lib.sh"; shift; ops_compose "$@"' _ "$vm" "$@"; }
src_compose() {
  docker compose --env-file "$src/.env" -f "$src/infra/docker/compose.local.yml" \
    -f "$src/infra/docker/compose.public.yml" -f "$src/infra/docker/compose.cloudflare-tunnel.yml" \
    -f "$src/infra/docker/compose.migration-source-test.yml" --profile public-tunnel "$@"
}
psql_in() { # container args...
  local container="$1"
  shift
  docker exec -i "$container" sh -c \
    'psql -X -q -v ON_ERROR_STOP=1 -At -F "	" -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}
row_counts() { # container
  psql_in "$1" -c "select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name <> '_prisma_migrations' order by table_name"
}
migrations_of() {
  psql_in "$1" -c "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by migration_name"
}
storage_listing() { # parent-dir
  (cd "$1" && find storage -type f -exec shasum -a 256 {} + | sort)
}
is_running() { [[ "$(docker inspect --format '{{.State.Status}}' "$1" 2>/dev/null)" == running ]]; }
set_env() { # file key value (file kept 0600)
  local tmp="$work/env.tmp"
  grep -v "^$2=" "$1" >"$tmp" || true
  printf '%s=%s\n' "$2" "$3" >>"$tmp"
  cat "$tmp" >"$1"
  rm -f "$tmp"
}
sets_in() { ls -1 "$1" 2>/dev/null | grep -E '^bestar-backup-[0-9]{8}T[0-9]{6}Z$' | sort -r || true; }
retarget_vm() { # new data root: detach the cloud project, then point the VM .env at it
  lib_compose down --remove-orphans >>"$log" 2>&1 || true
  mkdir -p "$1"
  set_env "$vm/.env" BESTAR_DATA_ROOT "$1"
  "$vm/scripts/cloud-data-root-init.sh" "$1" >>"$log" 2>&1
}

cleanup() {
  local status=$?
  trap - EXIT
  set +e
  if (( status != 0 )); then
    for c in bestar_api_migsrc bestar_api_cloud; do
      echo "### last log lines of $c" >>"$log"
      docker logs --tail 40 "$c" >>"$log" 2>&1
    done
  fi
  if [[ -d "$vm" ]]; then
    lib_compose --profile public-tunnel-test down --remove-orphans >/dev/null 2>&1
  fi
  if [[ -d "$src" ]]; then
    src_compose down --remove-orphans >/dev/null 2>&1
  fi
  docker volume rm bestar-migration-source_bestar_postgres_data >/dev/null 2>&1
  docker image rm bestar_api_migsrc:latest bestar_web_migsrc:latest bestar_worker_python_migsrc:latest >/dev/null 2>&1
  if [[ "$keep" == true ]]; then
    echo "kept $work" >&2
  elif [[ "$work" == */bestar-cloud-08.* ]]; then
    [[ -n "${tools_image:-}" ]] && docker run --rm -v "$work:/w" "$tools_image" sh -c 'rm -rf /w/* /w/.[!.]*' >/dev/null 2>&1
    rm -rf "$work"
  fi
  if (( status == 0 )) && [[ "$contract_completed" == true ]]; then
    echo "CLOUD_MIGRATION_CONTRACT:PASS" | tee -a "$results"
  else
    echo "CLOUD_MIGRATION_CONTRACT:FAIL" | tee -a "$results"
    (( status != 0 )) || status=1
  fi
  exit "$status"
}
trap cleanup EXIT
contract_start="$(date +%s)"

# --- 1. two throw-away hosts -------------------------------------------------------------
phase setup
mkdir -p "$src" "$office" "$winwork" "$inbox" "$wininbox"
(
  cd "$repo_root"
  git ls-files -z -co --exclude-standard \
    | xargs -0 sh -c 'for f; do [ -e "$f" ] && printf "%s\0" "$f"; done' _ \
    | tar --null -T - -cf -
) | tar -xf - -C "$src"
git -C "$src" init -q -b main
git -C "$src" config gc.auto 0
git -C "$src" add -A --force   # tracked files under ignored folders (docs/fixtures.md) must reach the clone
git -C "$src" -c user.name=contract -c user.email=contract@example.invalid commit -q -m "contract snapshot"
git -c gc.auto=0 clone -q --no-local "$src" "$vm"
git -C "$vm" config gc.auto 0
commit="$(git -C "$vm" rev-parse HEAD)"

tools_image="$(bash -c 'source "$1/scripts/cloud-ops/lib.sh" && ops_ensure_tools >&2 && echo "$OPS_TOOLS_IMAGE"' _ "$vm")"
docker run --rm -v "$office:/k" "$tools_image" sh -c 'age-keygen -o /k/identity 2>/dev/null && age-keygen -y /k/identity >/k/recipient.txt && chown '"$(id -u):$(id -g)"' /k/identity /k/recipient.txt'
chmod 0600 "$office/identity"

postgres_password="$(openssl rand -hex 24)"
jwt_secret="$(openssl rand -hex 32)"
src_password="$(openssl rand -hex 24)"
src_jwt="$(openssl rand -hex 32)"
token="eyJ$(openssl rand -base64 120 | tr '+/' '-_' | tr -d '=\n')"
for repo in "$src" "$vm"; do
  mkdir -p "$repo/.secrets"
  printf '%s\n' "$token" >"$repo/.secrets/cloudflare-tunnel-token"
  chmod 0400 "$repo/.secrets/cloudflare-tunnel-token"
done
umask 077
cat >"$vm/.env" <<ENV
POSTGRES_PASSWORD=$postgres_password
JWT_SECRET=$jwt_secret
PUBLIC_BASE_URL=https://contract-public.example.test
CORS_ORIGINS=https://contract-public.example.test
TRUSTED_PROXY_MODE=cloudflare-tunnel
TRUSTED_PROXY_CIDRS=10.250.50.10/32
BESTAR_DATA_ROOT=$work/data-unused
CLOUDFLARE_TUNNEL_TOKEN_FILE=$vm/.secrets/cloudflare-tunnel-token
CLOUD_DATA_ROOT_REQUIRE_MOUNTPOINT=false
CLOUD_PUBLIC_PROBE=false
CLOUD_MIGRATION_TARGET_MIN_FREE_MB=64
ENV
cat >"$src/.env" <<ENV
POSTGRES_PASSWORD=$src_password
JWT_SECRET=$src_jwt
PUBLIC_BASE_URL=https://contract-public.example.test
CORS_ORIGINS=https://contract-public.example.test
LAN_BROWSER_ORIGINS=http://192.168.250.10
LAN_BIND_ADDRESS=127.0.0.1
TRUSTED_PROXY_MODE=cloudflare-tunnel
TRUSTED_PROXY_CIDRS=10.250.60.10/32
CLOUDFLARE_TUNNEL_TOKEN_FILE=$src/.secrets/cloudflare-tunnel-token
ENV
umask 022
pass "setup: source and VM git copies at $(cut -c1-12 <<<"$commit"), synthetic secrets, office age key pair"

run "target-build dry run" pass mig_vm target-build
expect_out "target-build dry run" MIGRATION_DRY_RUN
run "target-build --apply (cloud images labelled with the VM commit)" pass mig_vm target-build --apply
for image in api web worker_python; do
  label="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "bestar_${image}_cloud:latest")"
  [[ "$label" == "$commit" ]] || die "bestar_${image}_cloud revision label is $label"
  docker tag "bestar_${image}_cloud:latest" "bestar_${image}_migsrc:latest"
done
pass "cloud images carry org.opencontainers.image.revision=<commit>; simulated source uses the same build"

# Real fixtures in the source storage/ (the tracked contract sample and, when
# present locally, a real unloading-plan workbook) plus a CJK/space boundary name.
mkdir -p "$src/storage/original_files/contract" "$src/storage/reports/contract"
cp "$repo_root/samples/contracts/pallet-calculation-v2.json" "$src/storage/reports/contract/"
real_fixture="$repo_root/samples/unloading-plans/CA-卡尔加里分仓单-CAIU9927541(1).xlsx"
if [[ -f "$real_fixture" ]]; then
  cp "$real_fixture" "$src/storage/original_files/contract/"
  pass "source storage seeded with a real unloading-plan fixture"
fi
printf 'boundary file: space and CJK name\n' >"$src/storage/original_files/contract/边界 文件.txt"
phase_end "phase setup+build"

# --- 2. Windows compatibility: static checks ------------------------------------------------
phase windows-static
cmd_file="$src/scripts/cloud-migration.cmd"
[[ "$(LC_ALL=C grep -c $'\r$' "$cmd_file")" == "$(wc -l <"$cmd_file" | tr -d ' ')" ]] || die "cloud-migration.cmd is not CRLF"
LC_ALL=C grep -q '[^[:print:][:space:]]' "$cmd_file" && die "cloud-migration.cmd is not ASCII"
for needle in 'Git\bin\bash.exe' 'BESTAR_GIT_BASH' '"%RUN_SCRIPT%" %*' 'source-preflight' 'source-rollback-import' 'MIGRATION_WINDOWS_SUBCOMMAND_NOT_ALLOWED'; do
  grep -qF -- "$needle" "$cmd_file" || die "cloud-migration.cmd lacks $needle"
done
grep -qiE 'goto allowed' "$cmd_file" && ! grep -qiE '"target-(import|preflight|verify)" goto allowed' "$cmd_file" \
  || die "cloud-migration.cmd must not forward target-* subcommands"
pass "Windows wrapper: CRLF, ASCII, Git Bash discovery, argument forwarding, Windows-only subcommands"
for f in "$src"/scripts/cloud-migration.sh "$src"/scripts/cloud-ops/lib.sh "$src"/scripts/cloud-ops/container/*.sh; do
  LC_ALL=C grep -q $'\r' "$f" && die "$f has CR line endings"
  bash -n "$f" || die "$f does not parse"
done
[[ "$(git -C "$src" check-attr eol -- scripts/cloud-migration.sh)" == *"eol: lf" ]] || die ".gitattributes does not force LF for .sh"
[[ "$(git -C "$src" check-attr eol -- scripts/cloud-migration.cmd)" == *"eol: crlf" ]] || die ".gitattributes does not force CRLF for .cmd"
pass "LF line endings and parse checks; .gitattributes forces LF for *.sh and CRLF for *.cmd on a Windows checkout"
host_lines="$(grep -vE '^[[:space:]]*#' "$src/scripts/cloud-migration.sh")"
if grep -Eq '(^|[^[:alnum:]_-])(mountpoint|flock|systemctl|numfmt|realpath|readlink -f|shasum|sha256sum)([^[:alnum:]_-]|$)' <<<"$host_lines"; then
  die "host-side migration script uses a tool that Git for Windows does not provide"
fi
grep -Eq '(^[[:space:]]*|[|;&][[:space:]]*|\$\()jq[[:space:]]' <<<"$host_lines" && die "host-side jq call (Git Bash has no jq)"
bad_mounts="$(grep -E -- '-v "' <<<"$host_lines" | grep -v 'ops_host_path' || true)"
[[ -z "$bad_mounts" ]] || die "docker bind mount without ops_host_path: $bad_mounts"
grep -q 'compose.local.yml")"' "$src/scripts/cloud-migration.sh" && grep -q 'ops_host_path "$R/infra/docker/compose.public.yml"' "$src/scripts/cloud-migration.sh" \
  || die "source compose files are not converted for Docker Desktop"
grep -q 'MSYS_NO_PATHCONV=1' "$src/scripts/cloud-ops/lib.sh" || die "lib.sh does not disable MSYS path conversion"
if grep -Eq 'api\.cloudflare\.com|cloudflared[[:space:]]+tunnel[[:space:]]+(route|create|delete)|nsupdate|dig[[:space:]]' "$src/scripts/cloud-migration.sh"; then
  die "the migration tool contains a DNS or Cloudflare API call"
fi
pass "host commands available in Git for Windows; every bind mount and compose file path converted; no DNS/Cloudflare calls"
phase_end "phase windows-static"

# --- 3. simulated Windows source ------------------------------------------------------------
phase source-start
run "source-start without the connector confirmation" MIGRATION_CONFIRMATION_REQUIRED mig_src source-start --apply
run "source-start dry run" pass mig_src source-start --confirm-cloud-connector-stopped
expect_out "source-start dry run" MIGRATION_DRY_RUN
is_running bestar_api_migsrc && die "dry run started the source"
run "start the simulated Windows production stack" pass mig_src source-start --confirm-cloud-connector-stopped --apply
docker exec bestar_api_migsrc pnpm --filter api prisma db seed >>"$log" 2>&1 || die "seed failed"
psql_in bestar_postgres_migsrc -c "insert into pallet_events (id, event_type, scan_payload, device_id, updated_at) values ('contract-source-scan-1', 'SCANNED', 'contract-synthetic', 'contract-device', now() - interval '1 hour')" >/dev/null
pass "source seeded (roles/permissions) plus one labelled synthetic scan event"
phase_end "phase source-start"

phase source-preflight
run "source-preflight (dry run)" pass mig_src source-preflight
expect_out "source-preflight" MIGRATION_SOURCE_PREFLIGHT:PASS
[[ ! -f "$winwork/source-preflight.rec" ]] || die "dry run wrote a record"

# Simulated Git Bash host: uname reports MINGW and cygpath converts paths, so
# the Windows branches (MSYS_NO_PATHCONV, ops_host_path via cygpath, no chown)
# run for real against Docker.
shim="$work/git-bash-shim"
mkdir -p "$shim"
printf '#!/bin/sh\nif [ "${1:-}" = "-s" ] || [ $# -eq 0 ]; then echo MINGW64_NT-10.0-19045; else exec /usr/bin/uname "$@"; fi\n' >"$shim/uname"
printf '#!/bin/sh\n# cygpath -m|-u PATH: the simulated host already uses forward-slash paths\nfor last; do :; done\nprintf "%%s\\n" "$last"\n' >"$shim/cygpath"
chmod +x "$shim/uname" "$shim/cygpath"
run "source-preflight on a simulated Git Bash host" pass env PATH="$shim:$PATH" CLOUD_MIGRATION_WORK_DIR="$winwork" "$src/scripts/cloud-migration.sh" source-preflight
run "source-freeze dry run on a simulated Git Bash host" pass env PATH="$shim:$PATH" CLOUD_MIGRATION_WORK_DIR="$winwork" "$src/scripts/cloud-migration.sh" source-freeze --role operator
is_running bestar_api_migsrc || die "dry run stopped the source"
pass "Git Bash code paths exercised (MINGW uname, cygpath conversion)"

docker exec bestar_redis_migsrc redis-cli ZADD bull:bestar-async-jobs:waiting-children 1 contract-fake-job >/dev/null
run "source queue not empty (preflight)" MIGRATION_SOURCE_QUEUE_NOT_EMPTY mig_src source-preflight
run "source queue not empty (freeze refuses before stopping anything)" MIGRATION_SOURCE_QUEUE_NOT_EMPTY mig_src source-freeze --role operator --apply
is_running bestar_cloudflared_migsrc && is_running bestar_api_migsrc || die "a refused freeze stopped services"
docker exec bestar_redis_migsrc redis-cli ZREM bull:bestar-async-jobs:waiting-children contract-fake-job >/dev/null
# A checkout whose storage/ is not the one mounted into the running containers.
run "wrong checkout for the running instance" MIGRATION_SOURCE_STORAGE_MISMATCH env CLOUD_MIGRATION_WORK_DIR="$work/wrong-checkout-work" "$vm/scripts/cloud-migration.sh" source-preflight
run "role must be a role, not a name" MIGRATION_ROLE_INVALID mig_src source-freeze --role contract.person@example.invalid --apply
run "export before the freeze" MIGRATION_SOURCE_NOT_FROZEN mig_src source-export --recipients "$office/recipient.txt" --apply
run "source-preflight --apply" pass mig_src source-preflight --apply
[[ -f "$winwork/source-preflight.rec" ]] || die "preflight record missing"
phase_end "phase source-preflight"

# --- 4. freeze, export and the source fail-closed cases ---------------------------------------
phase source-freeze
run "source-freeze --apply" pass mig_src source-freeze --role operator --apply
expect_out "source-freeze" MIGRATION_SOURCE_FREEZE:PASS
for service in cloudflared nginx web api worker_python redis; do
  is_running "bestar_${service}_migsrc" && die "$service still running after the freeze"
done
is_running bestar_postgres_migsrc || die "postgres stopped by the freeze"
pass "freeze stopped cloudflared, nginx, web, api, worker-python and redis; postgres kept for the export"
phase_end "phase source-freeze"

phase export-negatives
run "source-export dry run" pass mig_src source-export --recipients "$office/recipient.txt"
expect_out "source-export dry run" MIGRATION_DRY_RUN
[[ -z "$(sets_in "$winwork/export")" ]] || die "dry run created a set"
psql_in bestar_postgres_migsrc -c "insert into pallet_events (id, event_type, updated_at) values ('contract-late-write', 'SCANNED', now())" >/dev/null
run "write after the freeze" MIGRATION_SOURCE_WRITTEN_AFTER_FREEZE mig_src source-export --recipients "$office/recipient.txt" --apply
psql_in bestar_postgres_migsrc -c "delete from pallet_events where id = 'contract-late-write'" >/dev/null
run "re-freeze after removing the late write" pass mig_src source-freeze --role operator --apply
run "dump and archive from different recovery points" MIGRATION_RECOVERY_POINT_MISMATCH env \
  CLOUD_MIGRATION_TEST_HOOK_AFTER_DUMP="printf 'late file\n' >'$src/storage/reports/contract/late.txt'" \
  CLOUD_MIGRATION_WORK_DIR="$winwork" "$src/scripts/cloud-migration.sh" source-export --recipients "$office/recipient.txt" --apply
rm -f "$src/storage/reports/contract/late.txt"
[[ -z "$(sets_in "$winwork/export")" && -z "$(ls -A "$winwork/export" 2>/dev/null)" ]] || die "a refused export left files"
docker start bestar_cloudflared_migsrc >/dev/null
run "ingress started again after the freeze" MIGRATION_SOURCE_NOT_FROZEN mig_src source-export --recipients "$office/recipient.txt" --apply
docker stop bestar_cloudflared_migsrc >/dev/null
run "source disk insufficient" MIGRATION_SOURCE_DISK_INSUFFICIENT env CLOUD_MIGRATION_MIN_FREE_MB=999999999 \
  CLOUD_MIGRATION_WORK_DIR="$winwork" "$src/scripts/cloud-migration.sh" source-export --recipients "$office/recipient.txt" --apply
run "private key given as a recipient" CLOUD_BACKUP_PRIVATE_KEY_ON_HOST mig_src source-export --recipients "$office/identity" --apply
phase_end "phase export-negatives"

# --- 5. target migration failure (fail closed, data root stays refused) ------------------------
phase target-migrate-failure
retarget_vm "$work/data-bad"
run "target-preflight --apply (receiving key, data root data-bad)" pass mig_vm target-preflight --apply
bad_recipient="$(sed -n 's/^MIGRATION_TARGET_RECIPIENT //p' <<<"$OUT")"
[[ "$bad_recipient" =~ ^age1 ]] || die "no receiving key printed"
printf '%s\n%s\n' "$(cat "$office/recipient.txt")" "$bad_recipient" >"$work/recipients-bad"
psql_in bestar_postgres_migsrc -c "insert into _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count) values ('contract-failed', 'contract', '29990101000000_contract_failed', now(), 0)" >/dev/null
run "re-freeze (source carries a failed migration)" pass mig_src source-freeze --role operator --apply
run "export the recovery point with the failed migration" pass mig_src source-export --recipients "$work/recipients-bad" --apply
bad_set="$(sed -n 's/^MIGRATION_SOURCE_EXPORT:PASS id=//p' <<<"$OUT")"
cp -R "$winwork/export/$bad_set" "$inbox/"
run "target migration fails" MIGRATION_TARGET_MIGRATE_FAILED mig_vm target-import --set "$inbox/$bad_set" --apply
is_running bestar_cloudflared_cloud && die "cloudflared started after a failed import"
is_running bestar_api_cloud && die "api running after a failed migration"
run "a failed target is never imported into again" MIGRATION_TARGET_NOT_EMPTY mig_vm target-preflight
psql_in bestar_postgres_migsrc -c "delete from _prisma_migrations where id = 'contract-failed'" >/dev/null
run "re-freeze (failed migration removed)" pass mig_src source-freeze --role operator --apply
phase_end "phase target-migrate-failure"

# --- 6. target preflight fail-closed cases ------------------------------------------------------
phase target-preflight
data_a="$work/data-a"
retarget_vm "$data_a"
run "target-preflight dry run" pass mig_vm target-preflight
expect_out "target-preflight" MIGRATION_DRY_RUN
[[ ! -e "$data_a/migration/identity" ]] || die "dry run created a key"
run "expected commit is not the checkout" MIGRATION_TARGET_CHECKOUT_MISMATCH mig_vm target-preflight --expected-commit 0000000000000000000000000000000000000000
original_web="$(docker image inspect --format '{{.Id}}' bestar_web_cloud:latest)"
printf 'FROM bestar_web_cloud:latest\n' | docker build -q --label org.opencontainers.image.revision=contract-other-commit -t bestar_web_cloud:latest - >>"$log" 2>&1
run "image built from another commit" MIGRATION_TARGET_IMAGE_COMMIT_MISMATCH mig_vm target-preflight
other_web="$(docker image inspect --format '{{.Id}}' bestar_web_cloud:latest)"
docker tag "$original_web" bestar_web_cloud:latest
docker image rm "$other_web" >/dev/null 2>&1 || true
lib_compose up -d --no-deps cloudflared >>"$log" 2>&1
run "cloud cloudflared already running" MIGRATION_TARGET_CLOUDFLARED_RUNNING mig_vm target-preflight
lib_compose stop cloudflared >>"$log" 2>&1
mkdir "$data_a/old-business-export"
run "unknown data in the data root" MIGRATION_TARGET_UNKNOWN_DATA mig_vm target-preflight
rmdir "$data_a/old-business-export"
printf 'existing\n' >"$data_a/storage/reports/existing.txt"
run "target storage not empty" MIGRATION_TARGET_NOT_EMPTY mig_vm target-preflight
rm -f "$data_a/storage/reports/existing.txt"
run "target disk insufficient" MIGRATION_TARGET_DISK_INSUFFICIENT env CLOUD_MIGRATION_TARGET_MIN_FREE_MB=999999999 "$vm/scripts/cloud-migration.sh" target-preflight
run "target-preflight --apply (receiving key)" pass mig_vm target-preflight --apply --expected-commit "$commit"
vm_recipient="$(sed -n 's/^MIGRATION_TARGET_RECIPIENT //p' <<<"$OUT")"
[[ "$vm_recipient" =~ ^age1 ]] || die "no receiving key printed"
printf '%s\n%s\n' "$(cat "$office/recipient.txt")" "$vm_recipient" >"$work/recipients-a"
phase_end "phase target-preflight"

# --- 7. forward migration ---------------------------------------------------------------------
phase source-export
run "source-export --apply" pass mig_src source-export --recipients "$work/recipients-a" --apply
set1="$(sed -n 's/^MIGRATION_SOURCE_EXPORT:PASS id=//p' <<<"$OUT")"
sums1="$(sed -n 's/^sha256sums_sha256=\([0-9a-f]*\).*/\1/p' <<<"$OUT")"
[[ -n "$set1" && -n "$sums1" ]] || die "export did not report the set and digest"
[[ "$(ls -A "$winwork/export/$set1" | sort | tr '\n' ' ')" == "COMPLETE SHA256SUMS index.json manifest.json.age postgres.sql.age storage.tar.gz.age " ]] \
  || die "unexpected set content"
grep -rqa 'PostgreSQL database dump' "$winwork/export" && die "plaintext dump in the export"
phase_end "phase source-export"

phase transfer
cp -R "$winwork/export/$set1" "$inbox/"
[[ "$(shasum -a 256 "$inbox/$set1/SHA256SUMS" | cut -d' ' -f1)" == "$sums1" ]] || die "digest differs after the copy"
pass "set copied to the VM; sha256sums_sha256 equal on both hosts"
phase_end "phase transfer"

phase import-negatives
tamper() { # name -> path of a tampered copy
  mkdir -p "$work/tampered/$1"
  cp -R "$inbox/$set1" "$work/tampered/$1/"
  printf '%s' "$work/tampered/$1/$set1"
}
reencrypt() { # set-dir shell-snippet: decrypt with the office key, change, re-encrypt to both recipients, re-sum
  docker run --rm --network none -v "$1:/set" -v "$office/identity:/keys/identity:ro" \
    -v "$work/recipients-a:/keys/recipients:ro" "$tools_image" bash -c "set -euo pipefail; $2
      cd /set && sha256sum postgres.sql.age storage.tar.gz.age manifest.json.age index.json >SHA256SUMS"
}
t="$(tamper bytes)"
printf 'X' | dd of="$t/storage.tar.gz.age" bs=1 seek=200 conv=notrunc 2>/dev/null
run "ciphertext changed in transit" CLOUD_BACKUP_CHECKSUM_MISMATCH mig_vm target-import --set "$t" --apply
t="$(tamper storage-hash)"
reencrypt "$t" 'age -d -i /keys/identity /set/manifest.json.age | jq ".storage.files[0].sha256 = (\"0\" * 64)" >/tmp/m.json; age -R /keys/recipients -o /set/manifest.json.age /tmp/m.json'
run "manifest file hash does not match the archive" CLOUD_RESTORE_STORAGE_HASH_MISMATCH mig_vm target-import --set "$t" --apply
t="$(tamper dump-hash)"
reencrypt "$t" 'age -d -i /keys/identity /set/manifest.json.age | jq ".postgres.dump.sha256 = (\"0\" * 64)" >/tmp/m.json; age -R /keys/recipients -o /set/manifest.json.age /tmp/m.json'
run "manifest dump hash does not match" CLOUD_RESTORE_DUMP_HASH_MISMATCH mig_vm target-import --set "$t" --apply
t="$(tamper corrupt-archive)"
reencrypt "$t" 'head -c 65536 /dev/urandom | age -R /keys/recipients -o /set/storage.tar.gz.age'
run "archive corrupted (valid checksums, broken content)" CLOUD_RESTORE_ARCHIVE_HASH_MISMATCH mig_vm target-import --set "$t" --apply
lib_compose up -d --no-deps cloudflared >>"$log" 2>&1
run "import while the cloud cloudflared runs" MIGRATION_TARGET_CLOUDFLARED_RUNNING mig_vm target-import --set "$inbox/$set1" --apply
lib_compose stop cloudflared >>"$log" 2>&1
run "target-import dry run" pass mig_vm target-import --set "$inbox/$set1"
expect_out "target-import dry run" MIGRATION_DRY_RUN
run "data root still in its initial state after refused imports" pass mig_vm target-preflight
phase_end "phase import-negatives"

phase target-import
run "target-import --apply" pass mig_vm target-import --set "$inbox/$set1" --apply
expect_out "target-import" MIGRATION_TARGET_IMPORT:PASS
is_running bestar_cloudflared_cloud && die "cloudflared started by the import"
run "target-import again refuses the now non-empty target" MIGRATION_TARGET_NOT_EMPTY mig_vm target-import --set "$inbox/$set1" --apply
phase_end "phase target-import"

phase target-verify
run "target-verify dry run" pass mig_vm target-verify
run "target-verify --apply" pass mig_vm target-verify --apply
expect_out "target-verify" MIGRATION_TARGET_VERIFY:PASS
[[ ! -e "$data_a/migration/identity" ]] || die "receiving key not removed"
[[ "$(row_counts bestar_postgres_cloud)" == "$(row_counts bestar_postgres_migsrc)" ]] || die "row counts differ between source and target"
[[ "$(migrations_of bestar_postgres_cloud)" == "$(migrations_of bestar_postgres_migsrc)" ]] || die "migrations differ"
[[ "$(storage_listing "$data_a")" == "$(storage_listing "$src")" ]] || die "storage files or hashes differ"
pass "target equals the frozen source: per-table rows, migrations, every storage file SHA-256"
phase_end "phase target-verify"

# --- 8. two-person cutover checklist ------------------------------------------------------------
phase checklist
cl="$work/cutover-checklist.jsonl"
run "checklist out of order" MIGRATION_CHECKLIST_ORDER mig_src cutover-checklist --file "$cl" --record 4 --role operator --apply
run "checklist role must be a role" MIGRATION_ROLE_INVALID mig_src cutover-checklist --file "$cl" --record 1 --role "Contract Person" --apply
run "checklist dry run" pass mig_src cutover-checklist --file "$cl" --record 1 --role operator
[[ ! -s "$cl" ]] || die "checklist dry run wrote a record"
for item in 1 2 3 4 5 6 7; do
  run "checklist item $item operator" pass mig_src cutover-checklist --file "$cl" --record "$item" --role operator --apply
  run "checklist item $item checker" pass mig_src cutover-checklist --file "$cl" --record "$item" --role checker --apply
done
run "checklist duplicate" MIGRATION_CHECKLIST_DUPLICATE mig_src cutover-checklist --file "$cl" --record 7 --role checker --apply
run "checklist incomplete" MIGRATION_CHECKLIST_INCOMPLETE mig_src cutover-checklist --file "$cl" --require-complete
for code in OFFLINE_QUEUES_EMPTY WINDOWS_CLOUDFLARED_STOPPED 'NO online connector' PUBLISHED_ROUTE_NGINX_8080 'http://nginx:8080' CLOUD_CONNECTOR_ONLY 'exactly one connector' WINDOWS_KEPT_STOPPED '30 days'; do
  expect_out "checklist text" "$code"
done
run "cloud start after the checklist (item 8: cloud cloudflared)" pass ops_vm start
for item in 8 9 10; do
  run "checklist item $item operator" pass mig_src cutover-checklist --file "$cl" --record "$item" --role operator --apply
  run "checklist item $item checker" pass mig_src cutover-checklist --file "$cl" --record "$item" --role checker --apply
done
run "checklist complete" pass mig_src cutover-checklist --file "$cl" --require-complete
expect_out "checklist complete" "MIGRATION_CHECKLIST:COMPLETE=10/10"
jq -e -s 'length == 20 and all(.[]; (keys | sort) == ["code","item","recordedAtEdmonton","recordedAtUtc","role"] and (.role == "operator" or .role == "checker") and (.recordedAtEdmonton | endswith("-06:00")))' "$cl" >/dev/null \
  || die "checklist records have unexpected fields"
pass "checklist: 10 items x 2 roles in order, role + UTC/Edmonton time only"
phase_end "phase checklist"

# --- 9. rollback path B: the cloud accepted writes ------------------------------------------------
phase rollback-b
run "rollback-assess right after cutover" pass mig_vm rollback-assess
expect_out "rollback-assess" ROLLBACK_ASSESS:CLOUD_WRITES_NONE
expect_out "rollback-assess" ROLLBACK_PATH:A_RESTART_WINDOWS
psql_in bestar_postgres_cloud -c "insert into pallet_events (id, event_type, scan_payload, device_id, updated_at) values ('contract-cloud-scan-1', 'SCANNED', 'contract-synthetic', 'contract-device', now())" >/dev/null
printf 'written on the cloud\n' >"$data_a/storage/reports/contract/cloud-write.txt"
run "rollback-assess after cloud writes" pass mig_vm rollback-assess
expect_out "rollback-assess" ROLLBACK_ASSESS:CLOUD_WRITES_DETECTED
expect_out "rollback-assess" ROLLBACK_PATH:B_EXPORT_CLOUD_RECOVERY_POINT
expect_out "rollback-assess" "LATEST_SCAN_EVENT"
cloud_rows_before_freeze="$(row_counts bestar_postgres_cloud)"
run "cloud-freeze --apply (cloud cloudflared first)" pass mig_vm cloud-freeze --role operator --apply
for service in cloudflared nginx web api worker_python redis; do
  is_running "bestar_${service}_cloud" && die "cloud $service still running after cloud-freeze"
done
run "source-rollback-prepare --apply" pass mig_src source-rollback-prepare --apply
win_recipient="$(sed -n 's/^MIGRATION_SOURCE_RECIPIENT //p' <<<"$OUT")"
printf '%s\n%s\n' "$(cat "$office/recipient.txt")" "$win_recipient" >"$work/recipients-win"
cp -R "$inbox/$set1" "$wininbox/"
run "rollback refuses the old cutover snapshot" MIGRATION_ROLLBACK_SET_NOT_NEWER mig_src source-rollback-import --set "$wininbox/$set1" --apply
run "cloud-export --apply (new cloud recovery point)" pass mig_vm cloud-export --recipients "$work/recipients-win" --apply
cset="$(sed -n 's/^MIGRATION_CLOUD_EXPORT:PASS id=//p' <<<"$OUT")"
cp -R "$data_a/migration/export/$cset" "$wininbox/"
run "source-rollback-import dry run" pass mig_src source-rollback-import --set "$wininbox/$cset"
expect_out "rollback dry run" MIGRATION_DRY_RUN
run "source-rollback-import --apply" pass mig_src source-rollback-import --set "$wininbox/$cset" --apply
[[ "$(row_counts bestar_postgres_migsrc)" == "$cloud_rows_before_freeze" ]] || die "Windows rows differ from the cloud recovery point"
[[ "$(psql_in bestar_postgres_migsrc -c "select count(*) from pallet_events where id = 'contract-cloud-scan-1'")" == 1 ]] || die "cloud write missing on Windows"
[[ -f "$src/storage/reports/contract/cloud-write.txt" ]] || die "cloud storage file missing on Windows"
[[ "$(storage_listing "$src")" == "$(storage_listing "$data_a")" ]] || die "Windows storage differs from the cloud"
keep_dir="$(ls -d "$winwork"/pre-rollback-* | sed -n 1p)"
[[ -s "$keep_dir/postgres.sql" && -d "$keep_dir/storage" && ! -e "$keep_dir/storage/reports/contract/cloud-write.txt" ]] || die "previous Windows data not kept"
pass "Windows now holds the newer cloud recovery point (cloud scan row and file); the old Windows data is kept, not reused"
run "restart Windows after path B" pass mig_src source-start --confirm-cloud-connector-stopped --apply
[[ "$(psql_in bestar_postgres_migsrc -c "select count(*) from pallet_events where id = 'contract-cloud-scan-1'")" == 1 ]] || die "cloud write lost after the restart"
phase_end "phase rollback-b (assess+freeze+export+restore+restart)"

# --- 10. rollback path A: second cutover, no cloud writes -----------------------------------------
phase rollback-a
run "second cutover: source-preflight --apply" pass mig_src source-preflight --apply
run "second cutover: source-freeze --apply" pass mig_src source-freeze --role checker --apply
source_rows="$(row_counts bestar_postgres_migsrc)"
data_b="$work/data-b"
retarget_vm "$data_b"
run "second cutover: target-preflight --apply" pass mig_vm target-preflight --apply
vm_recipient="$(sed -n 's/^MIGRATION_TARGET_RECIPIENT //p' <<<"$OUT")"
printf '%s\n%s\n' "$(cat "$office/recipient.txt")" "$vm_recipient" >"$work/recipients-b"
run "second cutover: source-export --apply" pass mig_src source-export --recipients "$work/recipients-b" --apply
set2="$(sed -n 's/^MIGRATION_SOURCE_EXPORT:PASS id=//p' <<<"$OUT")"
cp -R "$winwork/export/$set2" "$inbox/"
run "second cutover: target-import --apply" pass mig_vm target-import --set "$inbox/$set2" --apply
run "second cutover: target-verify --apply" pass mig_vm target-verify --apply
run "rollback-assess without cloud writes" pass mig_vm rollback-assess
expect_out "rollback-assess" ROLLBACK_ASSESS:CLOUD_WRITES_NONE
expect_out "rollback-assess" ROLLBACK_PATH:A_RESTART_WINDOWS
run "path A: cloud-freeze --apply" pass mig_vm cloud-freeze --role operator --apply
is_running bestar_cloudflared_cloud && die "cloud cloudflared running before the Windows restart"
run "path A: restart Windows unchanged" pass mig_src source-start --confirm-cloud-connector-stopped --apply
[[ "$(row_counts bestar_postgres_migsrc)" == "$source_rows" ]] || die "Windows data changed in path A"
pass "path A: Windows restarted on its unchanged data after the cloud tunnel stopped"
phase_end "phase rollback-a (second cutover+assess+restart)"

# --- 11. evidence hygiene ---------------------------------------------------------------------------
records="$(cat "$winwork"/*.rec "$data_b"/migration/*.rec "$cl" 2>/dev/null)"
for forbidden in "$postgres_password" "$jwt_secret" "$src_password" "$src_jwt" "$token" contract-public.example.test 192.168.250.10 AGE-SECRET-KEY; do
  if grep -qF -- "$forbidden" <<<"$records"; then die "records contain a secret or domain"; fi
done
if grep -Eq '[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}' <<<"$records"; then die "records contain an IP address"; fi
if grep -qa -e 'AGE-SECRET-KEY' "$data_b/migration"/*.json "$data_b/migration"/*.rec 2>/dev/null; then die "receiving key left"; fi
pass "records hold roles, times, ids and digests only (no secret, domain, IP or name)"
echo "contract total seconds=$(( $(date +%s) - contract_start ))" | tee -a "$timings" >>"$results"
contract_completed=true
