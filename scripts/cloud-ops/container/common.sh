# shellcheck shell=bash
# Shared helpers for scripts that run INSIDE the cloud ops tools image
# (infra/docker/cloud-ops-tools.Dockerfile). Bash 5, GNU coreutils, jq, age.
set -euo pipefail

fail() {
  local code="$1"
  shift
  echo "CLOUD_OPS_FAILED:$code" >&2
  if [[ $# -gt 0 ]]; then echo "  $*" >&2; fi
  exit 1
}

# Business time for America/Edmonton, with the same explicit rule as
# apps/api/src/common/operational-time.ts and worker_python/time_utils.py:
# from 2026-11-01T06:00:00Z (00:00 MDT) Alberta stays on UTC-6 permanently;
# earlier instants follow the IANA rules (all tz data versions agree there).
# The result never depends on the tz data shipped in this image.
PERMANENT_MDT_EPOCH=1793512800
edmonton_iso() {
  local epoch="$1"
  if (( epoch >= PERMANENT_MDT_EPOCH )); then
    date -u -d "@$((epoch - 21600))" '+%Y-%m-%dT%H:%M:%S-06:00'
  else
    TZ=America/Edmonton date -d "@$epoch" '+%Y-%m-%dT%H:%M:%S%:z'
  fi
}

utc_iso() {
  date -u -d "@$1" '+%Y-%m-%dT%H:%M:%SZ'
}

# The fixed file set of one backup (format bestar-cloud-backup/v1). Used by the
# scripts that source this file.
# shellcheck disable=SC2034
BACKUP_SET_FILES=(postgres.sql.age storage.tar.gz.age manifest.json.age index.json)
BACKUP_FORMAT="bestar-cloud-backup/v1"
MANIFEST_FORMAT="bestar-cloud-backup-manifest/v1"

# storage_inventory <parent-dir> <out.json>: every regular file under
# <parent-dir>/storage as [{path, bytes, sha256}] sorted by path. NUL-separated
# so any file name (spaces, CJK, newlines) is preserved exactly.
storage_inventory() {
  local parent="$1" out="$2" tmp
  tmp="$(mktemp -d)"
  (
    cd "$parent"
    find storage -type f -printf '%s\t%p\0' >"$tmp/sizes"
    find storage -type f -print0 | xargs -0 -r sha256sum -z >"$tmp/hashes"
  )
  jq -n --rawfile s "$tmp/sizes" --rawfile h "$tmp/hashes" '
    ($s | split("\u0000") | map(select(length > 0)
        | capture("^(?<b>[0-9]+)\t(?<p>.*)$"; "s"))
        | map({key: .p, value: (.b | tonumber)}) | from_entries) as $sizes
    | $h | split("\u0000") | map(select(length > 0)
        | capture("^(?<h>[0-9a-f]{64})  (?<p>.*)$"; "s")
        | {path: .p, bytes: $sizes[.p], sha256: .h})
    | sort_by(.path)
  ' >"$out"
  rm -f "$tmp/sizes" "$tmp/hashes"
  rmdir "$tmp"
}
