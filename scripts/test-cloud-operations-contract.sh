#!/usr/bin/env bash
# PUBLIC-DEPLOY-07 cloud host operations contract, run on a development machine.
#
#   scripts/test-cloud-operations-contract.sh [--quick] [--keep]
#
# It builds a throw-away "cloud host" next to the development stack:
#   - a clean git copy of this worktree (main, synchronized with a local bare
#     origin) whose root .env holds synthetic secrets only;
#   - a temporary BESTAR_DATA_ROOT, an age key pair whose private key lives in a
#     separate "office" directory, an offline cloudflared stub
#     (BESTAR_CLOUD_OPS_TEST_MODE=1), a local webhook receiver and a local
#     S3-compatible simulator (`rclone serve s3` from the tools image).
# Then it drives the real scripts: every negative case must fail with its
# stable CLOUD_OPS_FAILED code, and the positive flow
#   backup -> encrypt -> pull -> decrypt -> isolated restore -> verify -> cleanup
# must pass in pull mode and again in S3 mode. The cloud images are built from
# the clean copy first; --quick skips only the final `update --business-paused`. No real credential, domain or
# address is used; the development stack, its storage/ and volumes are never
# touched, and nothing runs `down -v`.
#
# Evidence: test-results/public-deploy-07/{results.txt,contract.log,webhook-payloads.jsonl}
set -euo pipefail

quick=false
keep=false
for arg in "$@"; do
  case "$arg" in
    --quick) quick=true ;;
    --keep) keep=true ;;
    *) echo "Usage: $0 [--quick] [--keep]" >&2; exit 64 ;;
  esac
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
evidence="$repo_root/test-results/public-deploy-07"
mkdir -p "$evidence"
results="$evidence/results.txt"
log="$evidence/contract.log"
payloads="$evidence/webhook-payloads.jsonl"
: >"$results"
: >"$log"
: >"$payloads"

for tool in docker git jq openssl curl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "CONTRACT_FAILED: $tool is required" >&2; exit 1; }
done
for project in bestar-cloud bestar-cloud-restore-drill; do
  if [[ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]]; then
    echo "CONTRACT_FAILED: project $project already has containers on this Docker host" >&2
    exit 1
  fi
done

work="$(mktemp -d "${TMPDIR:-/tmp}/bestar-cloud-07.XXXXXX")"
work="$(cd "$work" && pwd -P)"
copy="$work/repo"
data="$work/data"
office="$work/office"
vmkeys="$work/vm-keys"
s3_net="bestar-cloud-07-s3"
s3_name="bestar-cloud-07-s3"
hook_name="bestar-cloud-07-webhook"
export BESTAR_CLOUD_OPS_TEST_MODE=1

OUT=""
contract_completed=false
die() {
  echo "CONTRACT_FAILED: $*" >&2
  [[ -n "$OUT" ]] && printf '%s\n' "$OUT" | tail -n 40 >&2
  exit 1
}
pass() { echo "PASS $*" | tee -a "$results"; }

# run <name> <pass|CODE> command...: CODE means CLOUD_OPS_FAILED:<CODE> + non-zero exit.
run() {
  local name="$1" expected="$2" rc
  shift 2
  echo "### $name: ${*##*/}" >>"$log"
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

# run_rc <name> <expected-exit> command...
run_rc() {
  local name="$1" expected="$2" rc
  shift 2
  echo "### $name: ${*##*/}" >>"$log"
  set +e
  OUT="$("$@" 2>&1)"
  rc=$?
  set -e
  printf '%s\n' "$OUT" >>"$log"
  (( rc == expected )) || die "$name expected exit $expected, got $rc"
}

expect_line() { # name code [severity]
  grep -q "\"code\":\"$2\"" <<<"$OUT" || die "$1: missing $2"
  if [[ -n "${3:-}" ]]; then
    grep -q "\"severity\":\"$3\"" <<<"$(grep "\"code\":\"$2\"" <<<"$OUT")" || die "$1: $2 is not $3"
  fi
  pass "$1 -> $2"
}

ops() { "$copy/scripts/cloud-production.sh" "$@"; }
backup() { "$copy/scripts/cloud-backup.sh" "$@"; }
pull() { "$copy/scripts/cloud-backup-pull.sh" "$@"; }
drill() { "$copy/scripts/cloud-restore-drill.sh" "$@"; }
monitor() { "$copy/scripts/cloud-monitor.sh" "$@"; }
check_backups() { "$copy/scripts/check-cloud-backups.sh" "$@"; }
with_env() { env "$@"; }

set_env() { # key value: replace in the copy's root .env (kept 0600)
  local tmp="$work/env.tmp"
  grep -v "^$1=" "$copy/.env" >"$tmp" || true
  printf '%s=%s\n' "$1" "$2" >>"$tmp"
  cat "$tmp" >"$copy/.env"
  rm -f "$tmp"
}
unset_env() {
  local tmp="$work/env.tmp"
  grep -v "^$1=" "$copy/.env" >"$tmp" || true
  cat "$tmp" >"$copy/.env"
  rm -f "$tmp"
}

lib_compose() { # compose with the copy's fixed file list
  bash -c 'source "$1/scripts/cloud-ops/lib.sh"; shift; ops_compose "$@"' _ "$copy" "$@"
}
tools() {
  docker run --rm --network none -v "$copy/scripts/cloud-ops/container:/ops:ro" "$@"
}
psql_cloud() {
  docker exec -i bestar_postgres_cloud sh -c \
    'psql -X -q -v ON_ERROR_STOP=1 -At -F "	" -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}
row_counts() {
  psql_cloud -c "select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name"
}
started_at() {
  docker inspect --format '{{.Name}} {{.State.StartedAt}}' \
    $(docker ps -aq --filter label=com.docker.compose.project=bestar-cloud) | sort # word splitting intended
}
storage_listing() {
  (cd "$data" && find storage -type f -exec shasum -a 256 {} + | sort)
}
complete_sets() { # dir
  ls -1 "$1" 2>/dev/null | grep -E '^bestar-backup-[0-9]{8}T[0-9]{6}Z$' | sort -r || true
}

cleanup() {
  local status=$?
  trap - EXIT
  set +e
  if [[ -d "$copy" ]]; then
    drill_ids="$(docker ps -aq --filter label=com.docker.compose.project=bestar-cloud-restore-drill)"
    [[ -n "$drill_ids" ]] && docker rm -f $drill_ids >/dev/null 2>&1
    docker network rm bestar-cloud-restore-drill_default bestar-cloud-restore-drill_bestar_public_tunnel >/dev/null 2>&1
    lib_compose --profile public-tunnel-test down --remove-orphans >/dev/null 2>&1
  fi
  docker rm -f "$s3_name" "$hook_name" >/dev/null 2>&1
  docker network rm "$s3_net" >/dev/null 2>&1
  if [[ "$keep" == true ]]; then
    echo "kept $work" >&2
  elif [[ "$work" == */bestar-cloud-07.* ]]; then
    # PostgreSQL files belong to the container user; remove them from a container.
    [[ -n "${tools_image:-}" ]] && docker run --rm -v "$work:/w" "$tools_image" sh -c 'rm -rf /w/* /w/.[!.]*' >/dev/null 2>&1
    rm -rf "$work"
  fi
  # PASS only when the script really reached its last line (a parse error or an
  # unexpected exit can reach this trap with status 0).
  if (( status == 0 )) && [[ "$contract_completed" == true ]]; then
    echo "CLOUD_OPERATIONS_CONTRACT:PASS" | tee -a "$results"
  else
    echo "CLOUD_OPERATIONS_CONTRACT:FAIL" | tee -a "$results"
    (( status != 0 )) || status=1
  fi
  exit "$status"
}
trap cleanup EXIT

# --- 1. throw-away cloud host ------------------------------------------------------
echo "== setup" >&2
mkdir -p "$copy" "$office" "$vmkeys" "$work/restore-targets"
(
  cd "$repo_root"
  git ls-files -z -co --exclude-standard \
    | xargs -0 sh -c 'for f; do [ -e "$f" ] && printf "%s\0" "$f"; done' _ \
    | tar --null -T - -cf -
) | tar -xf - -C "$copy"
git -C "$copy" init -q -b main
# No background gc/maintenance in the throw-away repositories (it races the clone).
git -C "$copy" config gc.auto 0
git -C "$copy" config maintenance.auto false
git -C "$copy" add -A
git -C "$copy" -c user.name=contract -c user.email=contract@example.invalid commit -q -m "contract snapshot"
git -c gc.auto=0 clone -q --no-local --bare "$copy" "$work/origin.git"
git -C "$copy" remote add origin "$work/origin.git"
git -C "$copy" fetch -q origin
git -C "$copy" branch -q --set-upstream-to=origin/main main

tools_image="$(bash -c 'source "$1/scripts/cloud-ops/lib.sh" && ops_ensure_tools >&2 && echo "$OPS_TOOLS_IMAGE"' _ "$copy")"
docker run --rm -v "$office:/k" "$tools_image" sh -c 'age-keygen -o /k/identity 2>/dev/null && age-keygen -y /k/identity >/k/recipient.txt && chown '"$(id -u):$(id -g)"' /k/identity /k/recipient.txt'
chmod 0600 "$office/identity"
cp "$office/recipient.txt" "$vmkeys/recipients"
rm -f "$office/recipient.txt"

mkdir -p "$copy/.secrets"
token="eyJ$(openssl rand -base64 120 | tr '+/' '-_' | tr -d '=\n')"
printf '%s\n' "$token" >"$copy/.secrets/cloudflare-tunnel-token"
chmod 0400 "$copy/.secrets/cloudflare-tunnel-token"

# Local webhook receiver: nginx logs each request body (the alert JSON) raw.
cat >"$work/webhook.conf" <<'NGINX'
events {}
http {
  log_format body escape=none '$request_body';
  server {
    listen 8080;
    location = /hook { access_log /dev/stdout body; proxy_pass http://127.0.0.1:8081/; }
  }
  server { listen 8081; access_log off; location / { return 204; } }
}
NGINX
docker run -d --name "$hook_name" -p 127.0.0.1::8080 -v "$work/webhook.conf:/etc/nginx/nginx.conf:ro" nginx:1.27-alpine >/dev/null
hook_port="$(docker port "$hook_name" 8080/tcp | sed -n '1s/.*://p')"

postgres_password="$(openssl rand -hex 24)"
jwt_secret="$(openssl rand -hex 32)"
umask 077
cat >"$copy/.env" <<ENV
POSTGRES_PASSWORD=$postgres_password
JWT_SECRET=$jwt_secret
PUBLIC_BASE_URL=https://contract-public.example.test
CORS_ORIGINS=https://contract-public.example.test
TRUSTED_PROXY_MODE=cloudflare-tunnel
TRUSTED_PROXY_CIDRS=10.250.50.10/32
BESTAR_DATA_ROOT=$data
CLOUDFLARE_TUNNEL_TOKEN_FILE=$copy/.secrets/cloudflare-tunnel-token
CLOUD_DATA_ROOT_REQUIRE_MOUNTPOINT=false
CLOUD_BACKUP_AGE_RECIPIENTS_FILE=$vmkeys/recipients
CLOUD_BACKUP_OFFSITE_MODE=pull
CLOUD_BACKUP_MIN_FREE_MB=64
CLOUD_UPDATE_MIN_FREE_MB=1024
CLOUD_PUBLIC_PROBE=false
CLOUD_MONITOR_PUBLIC_URL_PROBE=false
CLOUD_MONITOR_MEMORY_WARN_PERCENT=100
CLOUD_MONITOR_MEMORY_CRITICAL_PERCENT=100
CLOUD_MONITOR_DISK_WARN_PERCENT=100
CLOUD_MONITOR_DISK_CRITICAL_PERCENT=100
ALERT_WEBHOOK_URL=http://127.0.0.1:$hook_port/hook
ENV
umask 022
pass "setup: git copy on main synchronized with origin, synthetic .env, age key pair (private key outside the VM paths)"

# --- 2. negative cases before the stack exists ---------------------------------------
echo "== preflight negatives" >&2
mv "$copy/.env" "$work/env.saved"
run "start without root .env" CLOUD_ENV_FILE_MISSING ops start
run "backup without root .env" CLOUD_ENV_FILE_MISSING backup create
mv "$work/env.saved" "$copy/.env"
chmod 0644 "$copy/.env"
run "root .env readable by others" CLOUD_ENV_FILE_PERMISSIONS ops start
chmod 0600 "$copy/.env"
saved_jwt="$(grep '^JWT_SECRET=' "$copy/.env")"
unset_env JWT_SECRET
run "required key missing" CLOUD_ENV_JWT_SECRET_MISSING ops start
printf '%s\n' "$saved_jwt" >>"$copy/.env"
set_env BESTAR_DATA_ROOT "$work/not-mounted"
run "data disk not mounted (directory missing)" CLOUD_DATA_ROOT_MISSING ops start
mkdir "$work/empty-mount-point"
set_env BESTAR_DATA_ROOT "$work/empty-mount-point"
run "data disk not mounted (empty mount point, no volume marker)" CLOUD_DATA_ROOT_NOT_MOUNTED ops start
set_env BESTAR_DATA_ROOT "$data"
mkdir "$data"
run "data root init" pass "$copy/scripts/cloud-data-root-init.sh" "$data"
run "update without a mode" CLOUD_UPDATE_MODE_REQUIRED ops update
run "allow-dirty outside validation" CLOUD_DIRTY_SWITCH_REQUIRES_VALIDATE_ONLY ops update --business-paused --allow-dirty

# Real fixtures in storage/: the tracked pallet contract sample and, when present
# locally, a real unloading-plan workbook (CJK and parentheses in its name).
mkdir -p "$data/storage/original_files/contract" "$data/storage/reports/contract"
cp "$repo_root/samples/contracts/pallet-calculation-v2.json" "$data/storage/reports/contract/"
real_fixture="$repo_root/samples/unloading-plans/CA-卡尔加里分仓单-CAIU9927541(1).xlsx"
if [[ -f "$real_fixture" ]]; then
  cp "$real_fixture" "$data/storage/original_files/contract/"
  pass "storage seeded with a real unloading-plan fixture"
fi
printf 'boundary file: space and CJK name\n' >"$data/storage/original_files/contract/边界 文件.txt"

# --- 3. start, status, validation ---------------------------------------------------
echo "== start" >&2
# Cloud images built from the clean copy, exactly like a fresh VM checkout
# (no git-ignored samples/ inside the images).
run "build cloud images from the clean checkout" pass lib_compose build api web worker-python
run "start (fixed overlays, no -f typed)" pass ops start
grep -q CLOUD_START:PASS <<<"$OUT" || die "start did not report CLOUD_START:PASS"
run "status" pass ops status
grep -q CLOUD_STATUS:HEALTHY <<<"$OUT" || die "status not healthy"
published="$(docker ps --filter label=com.docker.compose.project=bestar-cloud --format '{{.Ports}}' | grep -- '->' || true)"
[[ -z "$published" ]] || die "host port published: $published"
pass "no host port published by the cloud project"
docker exec bestar_api_cloud pnpm --filter api prisma db seed >>"$log" 2>&1 || die "seed failed"
pass "empty database seeded (default roles and permissions)"

echo "== update validation" >&2
run "update --validate-only" pass ops update --validate-only
touch "$copy/untracked-change.txt"
run "dirty worktree" CLOUD_GIT_WORKTREE_DIRTY ops update --validate-only
run "dirty worktree allowed only for validation" pass ops update --validate-only --allow-dirty
grep -q CLOUD_UPDATE_VALIDATION_WARNING:CLOUD_GIT_WORKTREE_DIRTY <<<"$OUT" || die "missing dirty warning"
rm -f "$copy/untracked-change.txt"
git -C "$copy" -c user.name=contract -c user.email=contract@example.invalid commit -q --allow-empty -m "local only"
run "branch ahead of upstream" CLOUD_GIT_NOT_SYNCHRONIZED ops update --validate-only
git -C "$copy" push -q origin main
docker exec bestar_redis_cloud redis-cli ZADD bull:bestar-async-jobs:waiting-children 1 contract-fake-job >/dev/null
run "queue not empty" CLOUD_QUEUE_NOT_EMPTY ops update --validate-only
docker exec bestar_redis_cloud redis-cli ZREM bull:bestar-async-jobs:waiting-children contract-fake-job >/dev/null
run "disk insufficient for image build" CLOUD_DISK_INSUFFICIENT with_env CLOUD_UPDATE_MIN_FREE_MB=999999999 "$copy/scripts/cloud-production.sh" update --validate-only
chmod 0644 "$copy/.secrets/cloudflare-tunnel-token"
run "tunnel token readable by others" CLOUD_TUNNEL_TOKEN_FILE_PERMISSIONS ops update --validate-only
chmod 0400 "$copy/.secrets/cloudflare-tunnel-token"

# --- 4. backup negatives --------------------------------------------------------------
echo "== backup negatives" >&2
run "encryption public key missing" CLOUD_BACKUP_RECIPIENTS_MISSING with_env CLOUD_BACKUP_AGE_RECIPIENTS_FILE="$vmkeys/missing" "$copy/scripts/cloud-backup.sh" create
cp "$office/identity" "$work/private-key-as-recipient"
run "private key placed on the VM" CLOUD_BACKUP_PRIVATE_KEY_ON_HOST with_env CLOUD_BACKUP_AGE_RECIPIENTS_FILE="$work/private-key-as-recipient" "$copy/scripts/cloud-backup.sh" create
rm -f "$work/private-key-as-recipient"
run "backup disk insufficient" CLOUD_DISK_INSUFFICIENT with_env CLOUD_BACKUP_MIN_FREE_MB=999999999 "$copy/scripts/cloud-backup.sh" create
docker stop bestar_postgres_cloud >/dev/null
run "backup failure (database down)" CLOUD_BACKUP_POSTGRES_DUMP_FAILED backup create
[[ -z "$(complete_sets "$data/backups")" && -z "$(ls -A "$data/backups" 2>/dev/null)" ]] || die "failed backup left files"
pass "failed backup leaves no set and no partial directory"
run "restart after database stop" pass ops start
api_before="$(docker inspect --format '{{.Image}} {{.State.StartedAt}}' bestar_api_cloud)"
run "update stops when the pre-update backup fails" CLOUD_UPDATE_BACKUP_FAILED with_env CLOUD_BACKUP_MIN_FREE_MB=999999999 "$copy/scripts/cloud-production.sh" update --business-paused
grep -q "CLOUD_OPS_FAILED:CLOUD_DISK_INSUFFICIENT" <<<"$OUT" || die "inner backup code missing"
[[ "$(docker inspect --format '{{.Image}} {{.State.StartedAt}}' bestar_api_cloud)" == "$api_before" ]] || die "stack changed after failed backup"
pass "nothing rebuilt or restarted after the failed backup"

# --- 5. pull mode: backup -> pull -> isolated restore -----------------------------------
echo "== pull mode" >&2
run "backup create" pass backup create
id1="$(sed -n 's/^CLOUD_BACKUP:PASS id=//p' <<<"$OUT")"
[[ -n "$id1" ]] || die "no backup id"
set_files="$(ls -A "$data/backups/$id1" | sort | tr '\n' ' ')"
[[ "$set_files" == "COMPLETE SHA256SUMS index.json manifest.json.age postgres.sql.age storage.tar.gz.age " ]] \
  || die "unexpected set content: $set_files"
for f in postgres.sql.age storage.tar.gz.age manifest.json.age; do
  grep -q 'age-encryption.org/v1' <<<"$(head -c 21 "$data/backups/$id1/$f")" || die "$f is not age ciphertext"
done
if grep -rqa -e 'PostgreSQL database dump' -e 'AGE-SECRET-KEY' "$data/backups" "$data/storage" "$copy/.env" "$vmkeys"; then
  die "plaintext dump or private key found on the VM side"
fi
jq -e 'has("storageFileCount") and (tostring | test("storage/|original_files|\\.xlsx") | not)' \
  "$data/backups/$id1/index.json" >/dev/null || die "index.json leaks paths"
pass "set = ciphertext + index + checksums only; no plaintext or private key on the VM"

run_rc "backup check before any off-site copy" 1 check_backups
expect_line "off-site copy missing" CLOUD_BACKUP_OFFSITE_MISSING critical
run "VM prune with keep=1 and one set" pass with_env CLOUD_BACKUP_LOCAL_KEEP=1 "$copy/scripts/cloud-backup.sh" prune
[[ -d "$data/backups/$id1" ]] || die "the only set was pruned"

run "office pull (default mode)" pass pull --source "local:$data/backups" --dest "$office/backups"
grep -q "pulled=1" <<<"$OUT" || die "expected one pulled set"
[[ -f "$data/backups/$id1/OFFSITE_CONFIRMED" ]] || die "no off-site confirmation on the VM"
run_rc "backup check after the pull" 0 check_backups
expect_line "off-site copy confirmed" CLOUD_BACKUP_OFFSITE_CONFIRMED ok
run "pull is idempotent" pass pull --source "local:$data/backups" --dest "$office/backups"
grep -q "pulled=0 already_present=1" <<<"$OUT" || die "second pull was not idempotent"

rows_before="$(row_counts)"
started_before="$(started_at)"
storage_before="$(storage_listing)"
run "restore drill (pull copy, isolated project)" pass drill --backup "$office/backups/$id1" --identity "$office/identity"
grep -q "CLOUD_RESTORE_DRILL:PASS" <<<"$OUT" || die "drill did not pass"
[[ "$(row_counts)" == "$rows_before" ]] || die "production rows changed during the drill"
[[ "$(started_at)" == "$started_before" ]] || die "production containers restarted during the drill"
[[ "$(storage_listing)" == "$storage_before" ]] || die "production storage changed during the drill"
[[ -z "$(docker ps -aq --filter label=com.docker.compose.project=bestar-cloud-restore-drill)" ]] || die "drill containers left"
[[ -z "$(ls -d "${TMPDIR:-/tmp}"/bestar-restore-drill.* 2>/dev/null)" ]] || die "drill target left behind"
pass "production project untouched by the drill; drill project and target cleaned up"

echo "== restore negatives" >&2
mkdir -p "$work/restore-targets/nonempty"
printf 'x\n' >"$work/restore-targets/nonempty/keep.txt"
run "restore target not empty" CLOUD_RESTORE_TARGET_NOT_EMPTY drill --backup "$office/backups/$id1" --identity "$office/identity" --target "$work/restore-targets/nonempty"
run "restore target inside the production data root" CLOUD_RESTORE_TARGET_IS_PRODUCTION drill --backup "$office/backups/$id1" --identity "$office/identity" --target "$data/restore-here"
[[ ! -e "$data/restore-here" ]] || die "refused drill created a directory in the production data root"

tamper_copy() { # name -> path of a copied set
  mkdir -p "$work/tampered/$1"
  cp -R "$office/backups/$id1" "$work/tampered/$1/"
  printf '%s' "$work/tampered/$1/$id1"
}
t="$(tamper_copy bytes)"
printf 'X' | dd of="$t/storage.tar.gz.age" bs=1 seek=200 conv=notrunc 2>/dev/null
run "ciphertext modified in transit" CLOUD_BACKUP_CHECKSUM_MISMATCH drill --backup "$t" --identity "$office/identity"

retamper_manifest() { # set-dir jq-filter: decrypt, edit, re-encrypt, re-sum (an attacker with the public key)
  tools -v "$1:/set" -v "$office/identity:/keys/identity:ro" -v "$vmkeys/recipients:/keys/recipients:ro" \
    "$tools_image" bash -c '
      set -euo pipefail
      age -d -i /keys/identity /set/manifest.json.age | jq "$1" >/tmp/m.json
      age -R /keys/recipients -o /set/manifest.json.age /tmp/m.json
      cd /set && sha256sum postgres.sql.age storage.tar.gz.age manifest.json.age index.json >SHA256SUMS' _ "$2"
}
t="$(tamper_copy storage-hash)"
retamper_manifest "$t" '.storage.files[0].sha256 = ("0" * 64)'
run "manifest file hash does not match storage" CLOUD_RESTORE_STORAGE_HASH_MISMATCH drill --backup "$t" --identity "$office/identity"
t="$(tamper_copy dump-hash)"
retamper_manifest "$t" '.postgres.dump.sha256 = ("0" * 64)'
run "manifest dump hash does not match" CLOUD_RESTORE_DUMP_HASH_MISMATCH drill --backup "$t" --identity "$office/identity"
t="$(tamper_copy row-count)"
retamper_manifest "$t" '.postgres.tables[0].rows += 1'
run "manifest row count does not match" CLOUD_RESTORE_ROW_COUNT_MISMATCH drill --backup "$t" --identity "$office/identity"
docker run --rm -v "$work:/w" "$tools_image" sh -c "age-keygen -o /w/wrong-identity 2>/dev/null; chown $(id -u):$(id -g) /w/wrong-identity"
chmod 0600 "$work/wrong-identity"
run "wrong private key" CLOUD_RESTORE_DECRYPT_FAILED drill --backup "$office/backups/$id1" --identity "$work/wrong-identity"
[[ -z "$(docker ps -aq --filter label=com.docker.compose.project=bestar-cloud-restore-drill)" ]] || die "failed drills left containers"
pass "failed drills leave no drill containers"

# Fallback to the office Windows host: the decrypted files are exactly what the
# existing restore scripts consume (plain SQL; archive with top-level storage/).
decrypted="$work/restore-targets/decrypted"
run "decrypt a set for another host" pass "$copy/scripts/cloud-backup-decrypt.sh" --backup "$office/backups/$id1" --identity "$office/identity" --output "$decrypted"
grep -q 'PostgreSQL database dump' <<<"$(head -c 4096 "$decrypted/postgres.sql")" || die "decrypted dump is not a pg_dump file"
jq -e --arg id "$id1" '.backupId == $id and (.storage.files | length) > 0' "$decrypted/manifest.json" >/dev/null || die "decrypted manifest invalid"
run "restore-storage.sh accepts the decrypted archive (dry run)" pass env DRY_RUN=1 STORAGE_ROOT="$work/restore-targets/windows-host/storage" "$copy/scripts/restore-storage.sh" "$decrypted/storage.tar.gz"
run "restore-postgres.sh accepts the decrypted dump (dry run)" pass env DRY_RUN=1 "$copy/scripts/restore-postgres.sh" "$decrypted/postgres.sql"
run "decrypt refuses a non-empty output" CLOUD_RESTORE_TARGET_NOT_EMPTY "$copy/scripts/cloud-backup-decrypt.sh" --backup "$office/backups/$id1" --identity "$office/identity" --output "$decrypted"
rm -f "$decrypted/postgres.sql" "$decrypted/storage.tar.gz" "$decrypted/manifest.json"
rmdir "$decrypted"

echo "== retention" >&2
sleep 1
run "second backup" pass backup create
id2="$(sed -n 's/^CLOUD_BACKUP:PASS id=//p' <<<"$OUT")"
sleep 1
run "third backup" pass backup create
id3="$(sed -n 's/^CLOUD_BACKUP:PASS id=//p' <<<"$OUT")"
run "VM prune keep=1 (one confirmed, one unconfirmed old set)" pass with_env CLOUD_BACKUP_LOCAL_KEEP=1 "$copy/scripts/cloud-backup.sh" prune
grep -q "CLOUD_BACKUP_PRUNE_SKIPPED_UNCONFIRMED id=$id2" <<<"$OUT" || die "unconfirmed set not reported"
[[ ! -e "$data/backups/$id1" && -d "$data/backups/$id2" && -d "$data/backups/$id3" ]] || die "VM prune deleted the wrong sets"
pass "VM prune deletes only off-site-confirmed sets beyond retention"
run "pull the new sets" pass pull --source "local:$data/backups" --dest "$office/backups"
run "VM prune after confirmation" pass with_env CLOUD_BACKUP_LOCAL_KEEP=1 "$copy/scripts/cloud-backup.sh" prune
[[ "$(complete_sets "$data/backups")" == "$id3" ]] || die "VM should keep only $id3"
run "office pull with keep=0" CLOUD_BACKUP_RETENTION_INVALID pull --source "local:$data/backups" --dest "$office/backups" --keep 0
run "office retention keep=1" pass pull --source "local:$data/backups" --dest "$office/backups" --keep 1
[[ "$(complete_sets "$office/backups")" == "$id3" ]] || die "office should keep only the newest set"
pass "office retention keeps the newest verified copy"

# --- 6. S3-compatible mode against a local simulator -----------------------------------
echo "== s3 mode" >&2
docker network create "$s3_net" >/dev/null
s3_key="contract$(openssl rand -hex 6)"
s3_secret="$(openssl rand -hex 20)"
docker run -d --name "$s3_name" --network "$s3_net" "$tools_image" \
  sh -c 'mkdir -p /data/bestar-offsite && exec rclone serve s3 --auth-key "$0,$1" --addr :8080 /data' "$s3_key" "$s3_secret" >/dev/null
umask 077
printf 'AWS_ACCESS_KEY_ID=%s\nAWS_SECRET_ACCESS_KEY=%s\n' "$s3_key" "$s3_secret" >"$vmkeys/s3-credentials"
printf 'AWS_ACCESS_KEY_ID=%s\nAWS_SECRET_ACCESS_KEY=%s\nS3_ENDPOINT=http://%s:8080\nS3_BUCKET=bestar-offsite\nS3_PREFIX=bestar-backups\nCLOUD_BACKUP_S3_DOCKER_NETWORK=%s\n' \
  "$s3_key" "$s3_secret" "$s3_name" "$s3_net" >"$office/s3.env"
umask 022
set_env CLOUD_BACKUP_OFFSITE_MODE s3
set_env CLOUD_BACKUP_S3_ENDPOINT "http://$s3_name:8080"
set_env CLOUD_BACKUP_S3_BUCKET bestar-offsite
set_env CLOUD_BACKUP_S3_DOCKER_NETWORK "$s3_net"
set_env CLOUD_BACKUP_S3_CREDENTIALS_FILE "$vmkeys/missing-credentials"
run "S3 credentials missing" CLOUD_OFFSITE_S3_CREDENTIALS_MISSING backup upload latest
set_env CLOUD_BACKUP_S3_CREDENTIALS_FILE "$vmkeys/s3-credentials"
set_env CLOUD_BACKUP_OFFSITE_KEEP 1
sleep 1
run "scheduled backup with S3 upload" pass backup scheduled
id4="$(sed -n 's/^CLOUD_BACKUP:PASS id=//p' <<<"$OUT")"
grep -q "CLOUD_BACKUP_UPLOAD:PASS id=$id4" <<<"$OUT" || die "S3 upload not reported"
grep -q '"code":"CLOUD_BACKUP_OFFSITE_CONFIRMED"' <<<"$OUT" || die "S3 confirmation not seen by the check"
sleep 1
run "second scheduled backup (off-site keep=1)" pass backup scheduled
id5="$(sed -n 's/^CLOUD_BACKUP:PASS id=//p' <<<"$OUT")"
remote_sets="$(docker run --rm --network "$s3_net" --env-file "$office/s3.env" -v "$copy/scripts/cloud-ops/container:/ops:ro" "$tools_image" /ops/s3.sh list)"
[[ "$remote_sets" == "$id5" ]] || die "remote should hold exactly $id5, got: $remote_sets"
pass "off-site retention keeps the newest verified upload"
run "off-site prune refuses to drop the protected copy" CLOUD_OFFSITE_PRUNE_UNSAFE \
  docker run --rm --network "$s3_net" --env-file "$office/s3.env" -v "$copy/scripts/cloud-ops/container:/ops:ro" "$tools_image" /ops/s3.sh prune 1 "$id4"
remote_sets="$(docker run --rm --network "$s3_net" --env-file "$office/s3.env" -v "$copy/scripts/cloud-ops/container:/ops:ro" "$tools_image" /ops/s3.sh list)"
[[ "$remote_sets" == "$id5" ]] || die "remote copy lost after a refused prune"
run "download from S3 on the office machine" pass pull --source s3 --s3-env-file "$office/s3.env" --dest "$office/s3-backups"
[[ "$(complete_sets "$office/s3-backups")" == "$id5" ]] || die "S3 download missing"
run "restore drill (S3 copy)" pass drill --backup "$office/s3-backups/$id5" --identity "$office/identity"
set_env CLOUD_BACKUP_OFFSITE_MODE pull

# --- 7. monitoring and alerts -----------------------------------------------------------
echo "== monitoring" >&2
run_rc "monitor baseline" 0 monitor run
for code in CLOUD_CONTAINERS_HEALTHY CLOUD_PUBLIC_LISTENER_OK CLOUD_MEMORY_OK CLOUD_DISK_DATA_OK CLOUD_DISK_BOOT_OK CLOUD_QUEUE_OK CLOUD_GENERATION_OK CLOUD_BACKUP_FRESH CLOUD_BACKUP_OFFSITE_CONFIRMED CLOUD_IDLE_EVIDENCE_INSUFFICIENT; do
  expect_line "monitor baseline" "$code" ok
done
[[ "$(wc -l <"$data/monitoring/metrics.jsonl")" -ge 1 ]] || die "no metrics recorded"

printf 'growth sample\n' >"$data/storage/reports/contract/growth.txt"
docker exec bestar_redis_cloud redis-cli ZADD bull:bestar-async-jobs:waiting-children 1 contract-fake-job >/dev/null
psql_cloud -c "insert into async_jobs (id, job_type, status, queue_name, target_type, target_id, idempotency_key, updated_at, finished_at) values ('contract-failed-job', 'UNLOADING_REPORT', 'FAILED', 'bestar-async-jobs', 'contract', 'contract', 'contract-failed-job', now(), now())" >/dev/null
docker stop bestar_web_cloud >/dev/null
run_rc "monitor with induced problems" 2 with_env \
  CLOUD_MONITOR_DISK_WARN_PERCENT=0 CLOUD_MONITOR_DISK_CRITICAL_PERCENT=1 \
  CLOUD_MONITOR_MEMORY_WARN_PERCENT=0 CLOUD_MONITOR_MEMORY_CRITICAL_PERCENT=1 \
  CLOUD_MONITOR_QUEUE_BACKLOG_MAX=0 CLOUD_MONITOR_FAILED_JOBS_MAX=0 \
  CLOUD_MONITOR_GROWTH_MIN_INTERVAL_SECONDS=0 CLOUD_MONITOR_STORAGE_GROWTH_MB_PER_DAY=0 \
  CLOUD_MONITOR_IDLE_MIN_SPAN_HOURS=0 CLOUD_MONITOR_IDLE_WARN_PERCENT=101 \
  CLOUD_BACKUP_MAX_AGE_HOURS=0 "$copy/scripts/cloud-monitor.sh" run
expect_line "monitor" CLOUD_CONTAINER_UNHEALTHY critical
grep -q '"subject":"web"' <<<"$(grep '"code":"CLOUD_CONTAINER_UNHEALTHY"' <<<"$OUT")" || die "unhealthy service not named"
expect_line "monitor" CLOUD_DISK_DATA_CRITICAL critical
expect_line "monitor" CLOUD_DISK_BOOT_CRITICAL critical
expect_line "monitor" CLOUD_MEMORY_CRITICAL critical
expect_line "monitor" CLOUD_QUEUE_BACKLOG warning
expect_line "monitor" CLOUD_GENERATION_FAILURES warning
expect_line "monitor" CLOUD_STORAGE_GROWTH_HIGH warning
expect_line "monitor" CLOUD_IDLE_RECLAIM_RISK warning
expect_line "monitor" CLOUD_BACKUP_STALE critical
docker exec bestar_redis_cloud redis-cli ZREM bull:bestar-async-jobs:waiting-children contract-fake-job >/dev/null
psql_cloud -c "delete from async_jobs where id = 'contract-failed-job'" >/dev/null
rm -f "$data/storage/reports/contract/growth.txt"
docker stop bestar_nginx_cloud >/dev/null
run_rc "monitor with the public listener down" 2 monitor run
expect_line "monitor" CLOUD_PUBLIC_LISTENER_UNHEALTHY critical
run "restart after monitoring faults" pass ops start
run_rc "idle report" 0 monitor idle-report

sleep 2
docker logs "$hook_name" 2>/dev/null | grep '^{' >"$payloads" || true
[[ "$(wc -l <"$payloads")" -ge 10 ]] || die "too few webhook payloads"
jq -e -s 'all(.[]; (keys - ["event","check","code","severity","value","threshold","unit","subject"]) == []
  and .event == "bestar_cloud_check" and (.code | test("^CLOUD_[A-Z_]+$"))
  and (.value == null or (.value | type) == "number") and .severity != "ok")' "$payloads" >/dev/null \
  || die "webhook payload has unexpected fields"
for forbidden in "$postgres_password" "$jwt_secret" "$token" "$s3_secret" "$s3_key" contract-public.example.test \
  "$data" "$work" "$copy" bestar-cloud_ example.test; do
  if grep -qF -- "$forbidden" "$payloads"; then die "webhook payload leaks a forbidden value"; fi
done
if grep -Eq '[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}' "$payloads"; then die "webhook payload contains an IP address"; fi
pass "$(wc -l <"$payloads" | tr -d ' ') webhook alerts: stable codes and numbers only, no secret/domain/IP/path"

# --- 8. reboot recovery with the systemd units --------------------------------------
echo "== reboot recovery" >&2
run "render systemd units" pass "$copy/scripts/cloud-install-systemd.sh" --output-dir "$work/systemd"
unit="$work/systemd/bestar-cloud.service"
grep -qx "RequiresMountsFor=$data" "$unit" || die "unit does not require the data mount"
grep -qx "ExecStart=$copy/scripts/cloud-production.sh start" "$unit" || die "unexpected ExecStart"
grep -qx "OnCalendar=\*-\*-\* 08:15:00 UTC" "$work/systemd/bestar-cloud-backup.timer" || die "unexpected backup schedule"
exec_start="$(sed -n 's/^ExecStart=//p' "$unit")"
exec_stop="$(sed -n 's/^ExecStop=//p' "$unit")"
rows_before="$(row_counts)"
run "ExecStop (shutdown)" pass $exec_stop
[[ -z "$(docker ps -q --filter label=com.docker.compose.project=bestar-cloud)" ]] || die "containers still running after ExecStop"
mv "$data/.bestar-data-root" "$work/marker.saved"
run "ExecStart with the data volume not mounted" CLOUD_DATA_ROOT_NOT_MOUNTED $exec_start
[[ -z "$(docker ps -q --filter label=com.docker.compose.project=bestar-cloud)" ]] || die "stack started without the data volume"
mv "$work/marker.saved" "$data/.bestar-data-root"
run "ExecStart after boot (volume mounted)" pass $exec_start
[[ "$(row_counts)" == "$rows_before" ]] || die "data changed across the simulated reboot"
pass "stack recovers after the simulated reboot with the same data"

# --- 9. full update ---------------------------------------------------------------------
if [[ "$quick" == true ]]; then
  echo "SKIPPED update --business-paused (quick mode)" | tee -a "$results"
else
  echo "== update --business-paused (builds images)" >&2
  sets_before="$(complete_sets "$data/backups" | wc -l | tr -d ' ')"
  run "update --business-paused" pass ops update --business-paused
  grep -q '^CLOUD_UPDATE:PASS' <<<"$OUT" || die "update did not pass"
  update_backup="$(sed -n 's/^backup=//p' <<<"$OUT")"
  [[ -f "$data/backups/$update_backup/COMPLETE" ]] || die "pre-update backup missing"
  (( $(complete_sets "$data/backups" | wc -l) == sets_before + 1 )) || die "update did not create exactly one backup"
  run "status after update" pass ops status
fi

run "final stop" pass ops stop
contract_completed=true
