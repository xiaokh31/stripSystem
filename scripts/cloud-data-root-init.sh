#!/usr/bin/env bash
# Prepare ${BESTAR_DATA_ROOT} for the cloud single-host profile
# (infra/docker/compose.cloud.yml). Idempotent and additive: it only creates
# missing directories and .gitkeep files, never deletes or rewrites data.
#
#   scripts/cloud-data-root-init.sh /path/to/block-volume-mount
#
# The data root itself must already exist (on the VM it is the mount point of
# the durable block volume). Compose binds use create_host_path: false, so an
# unprepared or unmounted data root fails the start instead of silently
# writing to the boot disk.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
data_root="${1:-${BESTAR_DATA_ROOT:-}}"

fail() {
  echo "CLOUD_DATA_ROOT_INIT_FAILED:$1" >&2
  exit 1
}

[[ -n "$data_root" ]] || fail "DATA_ROOT_REQUIRED"
[[ "$data_root" == /* ]] || fail "DATA_ROOT_NOT_ABSOLUTE"
[[ -d "$data_root" ]] || fail "DATA_ROOT_MISSING"
case "$(cd "$data_root" && pwd -P)" in
  "$(cd "$repo_root" && pwd -P)"/*) fail "DATA_ROOT_INSIDE_REPOSITORY" ;;
esac

# PostgreSQL: the postgres:17-alpine entrypoint (running as root) takes
# ownership and sets 0700 itself; we only make sure the directory exists and is
# not world-accessible. Never chmod 777.
if [[ ! -d "$data_root/postgres" ]]; then
  mkdir "$data_root/postgres"
  chmod 0700 "$data_root/postgres"
fi

# storage/: mirror the tracked layout (the directories that carry .gitkeep).
mkdir -p "$data_root/storage"
while IFS= read -r keep; do
  relative="${keep#storage/}"
  directory="$data_root/storage/$(dirname "$relative")"
  mkdir -p "$directory"
  [[ -e "$directory/.gitkeep" ]] || : >"$directory/.gitkeep"
done < <(git -C "$repo_root" ls-files 'storage/.gitkeep' 'storage/**/.gitkeep')

# Volume marker (PUBLIC-DEPLOY-07): written onto the mounted block volume.
# If the volume is not mounted at boot, the mount point is an empty directory
# on the boot disk without this file, and scripts/cloud-production.sh refuses
# to start (CLOUD_DATA_ROOT_NOT_MOUNTED).
[[ -e "$data_root/.bestar-data-root" ]] || printf 'bestar-data-root v1\n' >"$data_root/.bestar-data-root"

echo "cloud data root ready: postgres/ storage/ .bestar-data-root"
