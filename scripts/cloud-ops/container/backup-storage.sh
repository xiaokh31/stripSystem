#!/usr/bin/env bash
# backup-storage.sh: inventory and archive /src/storage (mounted read-only),
# then encrypt the archive through backup-stream.sh. The inventory (relative
# path, size, SHA-256 of every file) goes into the encrypted manifest.
source /ops/common.sh

[[ -d /src/storage ]] || fail CLOUD_BACKUP_STORAGE_MISSING
mkdir -p /out/.meta
storage_inventory /src /out/.meta/storage-files.json \
  || fail CLOUD_BACKUP_STORAGE_INVENTORY_FAILED

set +e
tar --sort=name --numeric-owner --format=gnu -C /src -cf - storage \
  | gzip -n \
  | /ops/backup-stream.sh storage.tar.gz
status=("${PIPESTATUS[@]}")
set -e
[[ "${status[0]}" == 0 && "${status[1]}" == 0 ]] || fail CLOUD_BACKUP_STORAGE_ARCHIVE_FAILED
[[ "${status[2]}" == 0 ]] || exit 1
echo "storage files=$(jq length /out/.meta/storage-files.json)"
