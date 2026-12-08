#!/usr/bin/env bash
# verify-set.sh <set-dir> [set-id]: a backup set is usable only when it is complete,
# contains exactly the v1 file set and every checksum matches.
source /ops/common.sh

dir="${1:?set dir required}"
id="${2:-$(basename "$dir")}"   # the id when the set is mounted under another name
[[ -f "$dir/COMPLETE" ]] || fail CLOUD_BACKUP_SET_INCOMPLETE "$id"
[[ "$(cat "$dir/COMPLETE")" == "$id" ]] || fail CLOUD_BACKUP_SET_INCOMPLETE "$id"
[[ -f "$dir/SHA256SUMS" ]] || fail CLOUD_BACKUP_CHECKSUM_MISMATCH "$id"
listed="$(awk '{print $2}' "$dir/SHA256SUMS" | sort | tr '\n' ' ')"
expected="$(printf '%s\n' "${BACKUP_SET_FILES[@]}" | sort | tr '\n' ' ')"
[[ "$listed" == "$expected" ]] || fail CLOUD_BACKUP_CHECKSUM_MISMATCH "$id"
(cd "$dir" && sha256sum --quiet --strict -c SHA256SUMS >/dev/null 2>&1) \
  || fail CLOUD_BACKUP_CHECKSUM_MISMATCH "$id"
jq -e --arg id "$id" --arg f "$BACKUP_FORMAT" '.format == $f and .backupId == $id' \
  "$dir/index.json" >/dev/null || fail CLOUD_BACKUP_INDEX_INVALID "$id"
echo "verified $id"
