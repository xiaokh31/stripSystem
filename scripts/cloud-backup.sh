#!/usr/bin/env bash
# PUBLIC-DEPLOY-07 encrypted, off-provider backups for the cloud host.
#
#   scripts/cloud-backup.sh create      one consistent recovery point, encrypted
#   scripts/cloud-backup.sh upload [ID] S3-compatible copy + verify (mode s3)
#   scripts/cloud-backup.sh prune       local retention (never an unconfirmed set)
#   scripts/cloud-backup.sh scheduled   create, upload (s3), prune, check
#   scripts/cloud-backup.sh list        sets and their off-site confirmation
#
# One set = ${CLOUD_BACKUP_DIR}/bestar-backup-<UTC>/ with postgres.sql.age,
# storage.tar.gz.age, manifest.json.age (all age-encrypted to the public
# recipients in CLOUD_BACKUP_AGE_RECIPIENTS_FILE), a plaintext index.json
# (counts and sizes only), SHA256SUMS and COMPLETE. The private key never
# exists on the VM. Settings: see .env.example "Cloud host operations".
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

SET_FILES="postgres.sql.age storage.tar.gz.age manifest.json.age index.json SHA256SUMS"

backup_settings() {
  OPS_BACKUP_DIR="$(ops_setting CLOUD_BACKUP_DIR "$OPS_DATA_ROOT/backups")"
  OPS_BACKUP_DIR="${OPS_BACKUP_DIR%/}"
  [[ "$OPS_BACKUP_DIR" == /* ]] || ops_fail CLOUD_BACKUP_DIR_INVALID "must be absolute"
  case "$OPS_BACKUP_DIR/" in
    "$OPS_DATA_ROOT/postgres/"* | "$OPS_DATA_ROOT/storage/"* | "$CLOUD_OPS_REPO_ROOT/"*)
      ops_fail CLOUD_BACKUP_DIR_INVALID "must not be inside postgres/, storage/ or the repository"
      ;;
  esac
  OPS_OFFSITE_MODE="$(ops_setting CLOUD_BACKUP_OFFSITE_MODE pull)"
  case "$OPS_OFFSITE_MODE" in pull | s3) ;; *) ops_fail CLOUD_BACKUP_OFFSITE_MODE_INVALID ;; esac
}

# Public recipients only. A private key on the VM defeats the design.
check_recipients() {
  local file
  file="$(ops_setting CLOUD_BACKUP_AGE_RECIPIENTS_FILE "")"
  [[ -n "$file" && -f "$file" ]] || ops_fail CLOUD_BACKUP_RECIPIENTS_MISSING
  if grep -q 'AGE-SECRET-KEY-' "$file"; then
    ops_fail CLOUD_BACKUP_PRIVATE_KEY_ON_HOST "the recipients file contains a private key"
  fi
  local count
  count="$(grep -Ev '^[[:space:]]*(#|$)' "$file" | grep -Ec '^age1[0-9a-z]{58,}$' || true)"
  local invalid
  invalid="$(grep -Ev '^[[:space:]]*(#|$)' "$file" | grep -Ev '^age1[0-9a-z]{58,}$' || true)"
  if [[ "$count" == 0 || -n "$invalid" ]]; then
    ops_fail CLOUD_BACKUP_RECIPIENTS_INVALID
  fi
  OPS_RECIPIENTS_FILE="$file"
}

check_backup_space() {
  mkdir -p "$OPS_BACKUP_DIR" 2>/dev/null || ops_fail CLOUD_BACKUP_DIR_NOT_WRITABLE
  chmod 0700 "$OPS_BACKUP_DIR" 2>/dev/null || true
  [[ -w "$OPS_BACKUP_DIR" ]] || ops_fail CLOUD_BACKUP_DIR_NOT_WRITABLE
  local need free
  need="$(ops_setting CLOUD_BACKUP_MIN_FREE_MB 1024)"
  ops_uint "$need" CLOUD_BACKUP_MIN_FREE_MB_INVALID
  free="$(ops_free_mb "$OPS_BACKUP_DIR")"
  (( free >= need )) || ops_fail CLOUD_DISK_INSUFFICIENT "backup dir free=${free}MiB required=${need}MiB"
}

ack_valid() { # set-dir -> 0 when OFFSITE_CONFIRMED matches the current SHA256SUMS
  local dir="$1" expected
  [[ -f "$dir/OFFSITE_CONFIRMED" && -f "$dir/SHA256SUMS" ]] || return 1
  expected="$(ops_sha256 "$dir/SHA256SUMS")"
  grep -q "\"sha256sumsSha256\":\"$expected\"" "$dir/OFFSITE_CONFIRMED"
}

write_ack() { # set-dir mode
  local dir="$1"
  printf '{"mode":"%s","confirmedAtUtc":"%s","sha256sumsSha256":"%s"}\n' \
    "$2" "$(ops_utc_now)" "$(ops_sha256 "$dir/SHA256SUMS")" >"$dir/OFFSITE_CONFIRMED.tmp"
  chmod 0600 "$dir/OFFSITE_CONFIRMED.tmp"
  mv "$dir/OFFSITE_CONFIRMED.tmp" "$dir/OFFSITE_CONFIRMED"
}

complete_sets() { # newest first
  local d
  [[ -d "$OPS_BACKUP_DIR" ]] || return 0
  for d in "$OPS_BACKUP_DIR"/bestar-backup-*; do
    [[ -f "$d/COMPLETE" ]] || continue
    ops_is_set_id "$(basename "$d")" && basename "$d"
  done | sort -r
}

remove_partial() { # id: partial dirs may hold root-owned files from the tools container
  ops_is_set_id "$1" || return 0
  [[ -d "$OPS_BACKUP_DIR/.partial-$1" ]] || return 0
  ops_tools -v "$(ops_host_path "$OPS_BACKUP_DIR"):/b" -- \
    bash -c 'rm -rf -- "/b/.partial-$1"' _ "$1" >/dev/null 2>&1 || true
}

QUIESCED_CONTAINERS=""
QUIESCED_AT=0
resume_writers() {
  if [[ -n "$QUIESCED_CONTAINERS" ]]; then
    # shellcheck disable=SC2086
    docker unpause $QUIESCED_CONTAINERS >/dev/null 2>&1 || echo "CLOUD_BACKUP_RESUME_FAILED" >&2
    QUIESCED_CONTAINERS=""
    ops_step "writers resumed after $(( $(date +%s) - QUIESCED_AT ))s"
  fi
}

cmd_create() {
  ops_load_env
  ops_check_data_root
  backup_settings
  check_recipients
  check_backup_space
  ops_lock
  ops_ensure_tools

  local postgres id partial created_epoch git_commit git_dirty quiesce
  postgres="$(ops_container_name postgres)"
  [[ "$(ops_container_status "$postgres")" == running\|healthy\|* ]] \
    || ops_fail CLOUD_BACKUP_POSTGRES_DUMP_FAILED "postgres container is not running and healthy"

  created_epoch="$(date -u +%s)"
  id="bestar-backup-$(date -u -d "@$created_epoch" +%Y%m%dT%H%M%SZ 2>/dev/null || date -u -r "$created_epoch" +%Y%m%dT%H%M%SZ)"
  [[ ! -e "$OPS_BACKUP_DIR/$id" ]] || ops_fail CLOUD_BACKUP_ID_EXISTS "$id"
  partial="$OPS_BACKUP_DIR/.partial-$id"
  BACKUP_PARTIAL_ID="$id"
  trap 'resume_writers; remove_partial "${BACKUP_PARTIAL_ID:-}"; ops_unlock' EXIT
  mkdir -m 0700 "$partial" "$partial/.meta"

  git_commit="$(git -C "$CLOUD_OPS_REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
  git_dirty=false
  [[ -z "$(git -C "$CLOUD_OPS_REPO_ROOT" status --porcelain 2>/dev/null)" ]] || git_dirty=true

  # Writers (api, worker-python) are paused so the dump, the storage archive
  # and the counts describe the same recovery point. They resume in the trap
  # even when a step fails.
  quiesce=false
  if ops_bool "$(ops_setting CLOUD_BACKUP_QUIESCE true)"; then
    QUIESCED_CONTAINERS="$(ops_container_name api) $(ops_container_name worker-python)"
    QUIESCED_AT="$(date +%s)"
    # shellcheck disable=SC2086
    docker pause $QUIESCED_CONTAINERS >/dev/null 2>&1 || {
      QUIESCED_CONTAINERS=""
      ops_fail CLOUD_BACKUP_QUIESCE_FAILED
    }
    quiesce=true
  fi
  ops_step "creating $id (writers quiesced=$quiesce)"

  local mounts=(-v "$(ops_host_path "$partial"):/out" -v "$(ops_host_path "$OPS_RECIPIENTS_FILE"):/keys/recipients:ro")
  set +e
  docker exec "$postgres" sh -c \
    'pg_dump --no-owner --no-privileges -U "$POSTGRES_USER" "$POSTGRES_DB"' 2>/dev/null \
    | ops_tools -i "${mounts[@]}" -- /ops/backup-stream.sh postgres.sql --expect-pg-dump >&2
  local status=("${PIPESTATUS[@]}")
  set -e
  [[ "${status[0]}" == 0 ]] || ops_fail CLOUD_BACKUP_POSTGRES_DUMP_FAILED
  [[ "${status[1]}" == 0 ]] || ops_fail CLOUD_BACKUP_POSTGRES_ENCRYPT_FAILED

  ops_tools "${mounts[@]}" -v "$(ops_host_path "$OPS_DATA_ROOT/storage"):/src/storage:ro" -- \
    /ops/backup-storage.sh >&2 || ops_fail CLOUD_BACKUP_STORAGE_FAILED

  ops_psql -c "select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name" \
    >"$partial/.meta/tables.tsv" || ops_fail CLOUD_BACKUP_ROW_COUNT_FAILED
  ops_psql -c "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by migration_name" \
    >"$partial/.meta/migrations.txt" || ops_fail CLOUD_BACKUP_MIGRATION_LIST_FAILED
  local pg_version pg_database
  pg_version="$(ops_psql -c 'show server_version' | tr -d '\r')" || ops_fail CLOUD_BACKUP_ROW_COUNT_FAILED
  pg_database="$(ops_psql -c 'select current_database()' | tr -d '\r')" || ops_fail CLOUD_BACKUP_ROW_COUNT_FAILED
  resume_writers

  ops_tools "${mounts[@]}" \
    -e BACKUP_ID="$id" -e CREATED_EPOCH="$created_epoch" -e GIT_COMMIT="$git_commit" \
    -e GIT_DIRTY="$git_dirty" -e COMPOSE_PROJECT="$CLOUD_PROJECT" -e QUIESCED="$quiesce" \
    -e PG_SERVER_VERSION="$pg_version" -e PG_DATABASE="$pg_database" \
    -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" -- \
    /ops/backup-finalize.sh >&2 || ops_fail CLOUD_BACKUP_FINALIZE_FAILED

  # Nothing but ciphertext, the index and checksums may remain.
  local leftover
  leftover="$(cd "$partial" && ls -A | grep -Ev '^(postgres\.sql\.age|storage\.tar\.gz\.age|manifest\.json\.age|index\.json|SHA256SUMS|COMPLETE)$' || true)"
  [[ -z "$leftover" ]] || ops_fail CLOUD_BACKUP_PLAINTEXT_LEFT
  mv "$partial" "$OPS_BACKUP_DIR/$id"
  BACKUP_PARTIAL_ID=""
  ops_tools -v "$(ops_host_path "$OPS_BACKUP_DIR/$id"):/set:ro" -- /ops/verify-set.sh /set "$id" >/dev/null \
    || ops_fail CLOUD_BACKUP_VERIFY_FAILED
  echo "CLOUD_BACKUP:PASS id=$id"
  LAST_BACKUP_ID="$id"
}

s3_tools() { # args for s3.sh, with credentials from the secret file only
  local creds endpoint bucket network
  creds="$(ops_setting CLOUD_BACKUP_S3_CREDENTIALS_FILE "")"
  endpoint="$(ops_setting CLOUD_BACKUP_S3_ENDPOINT "")"
  bucket="$(ops_setting CLOUD_BACKUP_S3_BUCKET "")"
  [[ -n "$endpoint" && -n "$bucket" ]] || ops_fail CLOUD_OFFSITE_S3_CONFIG_MISSING
  [[ -n "$creds" && -f "$creds" ]] || ops_fail CLOUD_OFFSITE_S3_CREDENTIALS_MISSING
  ops_require_private_file "$creds" CLOUD_OFFSITE_S3_CREDENTIALS
  network="$(ops_setting CLOUD_BACKUP_S3_DOCKER_NETWORK bridge)"
  local extra=()
  while [[ $# -gt 0 && "$1" != -- ]]; do extra+=("$1"); shift; done
  shift
  ops_tools --network "$network" --env-file "$(ops_host_path "$creds")" \
    -e S3_ENDPOINT="$endpoint" -e S3_BUCKET="$bucket" \
    -e S3_PREFIX="$(ops_setting CLOUD_BACKUP_S3_PREFIX bestar-backups)" \
    -e S3_REGION="$(ops_setting CLOUD_BACKUP_S3_REGION auto)" \
    ${extra[@]+"${extra[@]}"} -- /ops/s3.sh "$@"
}

cmd_upload() {
  ops_load_env
  backup_settings
  [[ "$OPS_OFFSITE_MODE" == s3 ]] || ops_fail CLOUD_BACKUP_OFFSITE_MODE_NOT_S3
  ops_ensure_tools
  local id="${1:-latest}" keep
  [[ "$id" == latest ]] && id="$(complete_sets | sed -n 1p)"
  ops_is_set_id "$id" && [[ -f "$OPS_BACKUP_DIR/$id/COMPLETE" ]] || ops_fail CLOUD_BACKUP_SET_INCOMPLETE "$id"
  keep="$(ops_setting CLOUD_BACKUP_OFFSITE_KEEP 30)"
  [[ "$keep" =~ ^[0-9]+$ && "$keep" -ge 1 ]] || ops_fail CLOUD_BACKUP_RETENTION_INVALID offsite
  ops_tools -v "$(ops_host_path "$OPS_BACKUP_DIR/$id"):/set:ro" -- /ops/verify-set.sh /set "$id" >/dev/null \
    || ops_fail CLOUD_BACKUP_VERIFY_FAILED
  s3_tools -v "$(ops_host_path "$OPS_BACKUP_DIR/$id"):/set:ro" -- upload "$id" >&2 || exit 1
  write_ack "$OPS_BACKUP_DIR/$id" s3
  # Off-site retention runs only after this set is uploaded and verified, and
  # s3.sh refuses to prune unless that set is among the kept ones, so the last
  # verified off-site copy can never be deleted.
  s3_tools -- prune "$keep" "$id" >&2 || exit 1
  echo "CLOUD_BACKUP_UPLOAD:PASS id=$id"
}

cmd_prune() {
  ops_load_env
  backup_settings
  local keep keep_days now index=0 id dir age_days deleted=0 skipped=0
  keep="$(ops_setting CLOUD_BACKUP_LOCAL_KEEP 7)"
  keep_days="$(ops_setting CLOUD_BACKUP_LOCAL_KEEP_DAYS 0)"
  [[ "$keep" =~ ^[0-9]+$ && "$keep" -ge 1 ]] || ops_fail CLOUD_BACKUP_RETENTION_INVALID local
  ops_uint "$keep_days" CLOUD_BACKUP_RETENTION_INVALID
  now="$(date -u +%s)"
  for id in $(complete_sets); do
    index=$((index + 1))
    (( index <= keep )) && continue
    age_days=$(( (now - $(ops_id_epoch "$id")) / 86400 ))
    (( keep_days > 0 && age_days < keep_days )) && continue
    dir="$OPS_BACKUP_DIR/$id"
    if ! ack_valid "$dir"; then
      echo "CLOUD_BACKUP_PRUNE_SKIPPED_UNCONFIRMED id=$id" >&2
      skipped=$((skipped + 1))
      continue
    fi
    rm -f "$dir/COMPLETE"
    # shellcheck disable=SC2086
    (cd "$dir" && rm -f $SET_FILES OFFSITE_CONFIRMED)
    rmdir "$dir" 2>/dev/null || echo "CLOUD_BACKUP_PRUNE_LEFTOVER id=$id" >&2
    deleted=$((deleted + 1))
  done
  echo "CLOUD_BACKUP_PRUNE:PASS deleted=$deleted skipped_unconfirmed=$skipped"
}

cmd_list() {
  ops_load_env
  backup_settings
  local id
  for id in $(complete_sets); do
    if ack_valid "$OPS_BACKUP_DIR/$id"; then echo "$id offsite=confirmed"; else echo "$id offsite=unconfirmed"; fi
  done
}

cmd_scheduled() {
  cmd_create
  if [[ "$OPS_OFFSITE_MODE" == s3 ]]; then
    "$0" upload "$LAST_BACKUP_ID"
  fi
  ops_unlock
  "$0" prune
  "$CLOUD_OPS_REPO_ROOT/scripts/check-cloud-backups.sh"
}

case "${1:-}" in
  create) cmd_create ;;
  upload) shift; cmd_upload "${1:-latest}" ;;
  prune) cmd_prune ;;
  list) cmd_list ;;
  scheduled) cmd_scheduled ;;
  *)
    echo "Usage: $0 create | upload [ID|latest] | prune | list | scheduled" >&2
    exit 64
    ;;
esac
