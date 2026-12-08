#!/usr/bin/env bash
# PUBLIC-DEPLOY-07: decrypt one verified backup set for a restore on another
# host (the office Windows host is the fallback when the free cloud goes away).
# Runs where the private key is (never on the cloud VM); needs Docker only.
#
#   scripts/cloud-backup-decrypt.sh --backup DIR/bestar-backup-<UTC> --identity KEYFILE --output EMPTY_DIR
#
# Output (plaintext, keep it on an encrypted/limited-access disk and delete it
# after the restore):
#   postgres.sql      plain SQL for scripts/restore-postgres.sh
#   storage.tar.gz    archive with top-level storage/ for scripts/restore-storage.sh
#   manifest.json     row counts, migrations and per-file SHA-256 to compare after restoring
# Every file is checked against the manifest before it is written out.
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

backup=""
identity=""
output=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup) backup="${2%/}"; shift 2 ;;
    --identity) identity="$2"; shift 2 ;;
    --output) output="${2%/}"; shift 2 ;;
    *) echo "Usage: $0 --backup SET_DIR --identity KEY_FILE --output EMPTY_DIR" >&2; exit 64 ;;
  esac
done
[[ -n "$backup" && -d "$backup" ]] || ops_fail CLOUD_RESTORE_BACKUP_MISSING
ops_is_set_id "$(basename "$backup")" || ops_fail CLOUD_RESTORE_BACKUP_MISSING "not a backup set directory"
[[ -n "$identity" && -s "$identity" ]] || ops_fail CLOUD_RESTORE_IDENTITY_MISSING
ops_require_private_file "$identity" CLOUD_RESTORE_IDENTITY
[[ -n "$output" ]] || ops_fail CLOUD_RESTORE_TARGET_INVALID
if [[ -e "$output" ]]; then
  [[ -d "$output" && -z "$(ls -A "$output")" ]] || ops_fail CLOUD_RESTORE_TARGET_NOT_EMPTY
else
  mkdir -p "$output"
fi
chmod 0700 "$output"

ops_ensure_tools
ops_tools -v "$(ops_host_path "$backup"):/set:ro" -- /ops/verify-set.sh /set "$(basename "$backup")" >&2 || exit 1
for step in manifest archive dump; do
  ops_tools -v "$(ops_host_path "$backup"):/set:ro" -v "$(ops_host_path "$identity"):/keys/identity:ro" \
    -v "$(ops_host_path "$output"):/work" -- /ops/restore-verify.sh "$step" >&2 || exit 1
done
ops_tools -v "$(ops_host_path "$output"):/work" -- chown "$(id -u):$(id -g)" \
  /work/manifest.json /work/storage.tar.gz /work/postgres.sql >/dev/null 2>&1 || true
echo "CLOUD_BACKUP_DECRYPT:PASS backup=$(basename "$backup")"
