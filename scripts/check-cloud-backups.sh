#!/usr/bin/env bash
# PUBLIC-DEPLOY-07 backup checks for the cloud host and for the machine that
# pulls the encrypted sets.
#
#   scripts/check-cloud-backups.sh                 # on the VM: CLOUD_BACKUP_DIR from .env
#   scripts/check-cloud-backups.sh --dir DIR --no-offsite   # on the puller
#
# Checks: integrity of the newest set, age of the newest successful backup,
# age of the newest set with a valid off-site confirmation, and an abnormal
# size or file-count drop against the previous set. Prints JSON lines
# (event bestar_cloud_check, stable code, numbers only) and posts non-ok lines
# to ALERT_WEBHOOK_URL. Exit 0 ok, 1 when any check alerts.
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

dir=""
check_offsite=true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) dir="$2"; shift 2 ;;
    --no-offsite) check_offsite=false; shift ;;
    *) echo "Usage: $0 [--dir DIR] [--no-offsite]" >&2; exit 64 ;;
  esac
done

if [[ -z "$dir" ]]; then
  [[ -f "$CLOUD_OPS_ENV_FILE" ]] || ops_fail CLOUD_ENV_FILE_MISSING
  data_root="$(ops_env_value BESTAR_DATA_ROOT)"
  [[ -n "$data_root" ]] || ops_fail CLOUD_ENV_BESTAR_DATA_ROOT_MISSING
  dir="$(ops_setting CLOUD_BACKUP_DIR "${data_root%/}/backups")"
fi
[[ -d "$dir" ]] || ops_fail CLOUD_BACKUP_DIR_MISSING

max_age="$(ops_setting CLOUD_BACKUP_MAX_AGE_HOURS 25)"
offsite_max_age="$(ops_setting CLOUD_BACKUP_OFFSITE_MAX_AGE_HOURS 49)"
max_drop="$(ops_setting CLOUD_BACKUP_MAX_DROP_PERCENT 50)"
for value in "$max_age" "$offsite_max_age" "$max_drop"; do
  ops_uint "$value" CLOUD_BACKUP_CHECK_THRESHOLD_INVALID
done

ops_ensure_tools
set +e
ops_tools -v "$(ops_host_path "$dir"):/backups:ro" \
  -e MAX_AGE_HOURS="$max_age" -e OFFSITE_MAX_AGE_HOURS="$offsite_max_age" \
  -e MAX_DROP_PERCENT="$max_drop" -e CHECK_OFFSITE="$check_offsite" -- \
  /ops/check-sets.sh | ops_forward_alerts
status=("${PIPESTATUS[@]}")
set -e
exit "${status[0]}"
