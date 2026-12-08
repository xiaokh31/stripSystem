#!/usr/bin/env bash
# PUBLIC-DEPLOY-07: render the systemd units for the cloud host.
#
#   scripts/cloud-install-systemd.sh --output-dir DIR [--user OPS_USER]
#
# Renders infra/systemd/*.service|*.timer with this checkout's path, the data
# root from the root .env and the operations user (must be in the docker
# group). It only writes into DIR; installing is an explicit operator step:
#
#   sudo install -m 0644 DIR/bestar-cloud*.service DIR/bestar-cloud*.timer /etc/systemd/system/
#   sudo systemctl daemon-reload
#   sudo systemctl enable --now bestar-cloud.service bestar-cloud-backup.timer bestar-cloud-monitor.timer
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

output=""
user="$(id -un)"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output-dir) output="$2"; shift 2 ;;
    --user) user="$2"; shift 2 ;;
    *) echo "Usage: $0 --output-dir DIR [--user OPS_USER]" >&2; exit 64 ;;
  esac
done
[[ -n "$output" ]] || ops_fail CLOUD_SYSTEMD_OUTPUT_REQUIRED
[[ "$user" =~ ^[a-z_][a-z0-9_-]*$ ]] || ops_fail CLOUD_SYSTEMD_USER_INVALID
[[ -f "$CLOUD_OPS_ENV_FILE" ]] || ops_fail CLOUD_ENV_FILE_MISSING
data_root="$(ops_env_value BESTAR_DATA_ROOT)"
data_root="${data_root%/}"
[[ "$data_root" == /* ]] || ops_fail CLOUD_DATA_ROOT_NOT_ABSOLUTE
for value in "$data_root" "$CLOUD_OPS_REPO_ROOT"; do
  [[ "$value" =~ ^/[A-Za-z0-9/._-]+$ ]] || ops_fail CLOUD_SYSTEMD_PATH_UNSUPPORTED "use a path without spaces"
done
mkdir -p "$output"
for unit in "$CLOUD_OPS_REPO_ROOT"/infra/systemd/bestar-cloud*.service "$CLOUD_OPS_REPO_ROOT"/infra/systemd/bestar-cloud*.timer; do
  sed -e "s#@REPO_ROOT@#$CLOUD_OPS_REPO_ROOT#g" -e "s#@DATA_ROOT@#$data_root#g" -e "s#@OPS_USER@#$user#g" \
    "$unit" >"$output/$(basename "$unit")"
done
if grep -l '@[A-Z_]*@' "$output"/bestar-cloud* >/dev/null 2>&1; then
  ops_fail CLOUD_SYSTEMD_RENDER_INCOMPLETE
fi
echo "CLOUD_SYSTEMD_RENDER:PASS $(ls "$output" | grep -c '^bestar-cloud') units"
