#!/usr/bin/env bash
# migration-data.sh <command> (PUBLIC-DEPLOY-08, scripts/cloud-migration.sh)
#
# Data-root work that needs root inside the tools container (PostgreSQL files
# belong to the container user; restored files are written by this image).
#
#   inspect-target /d               the cloud data root is empty or in its initial state
#   install-storage /d              move the verified staging storage/ into /d/storage
#   verify-storage PARENT MANIFEST  PARENT/storage equals the manifest file list exactly
#   keygen DIR [UID GID]            one-time age key pair for receiving a migration set
#   remove PATH...                  remove migration work paths (only under /d/migration or /w)
source /ops/common.sh

# Entries a prepared data root may hold before the first import. Anything else
# is unknown data and the import refuses to touch the volume.
ALLOWED_TOP=".bestar-data-root postgres storage backups monitoring migration lost+found .cloud-ops.lock"

storage_is_scaffold() { # dir: only directories and empty .gitkeep files
  [[ -z "$(find "$1" -mindepth 1 \( -type f ! \( -name .gitkeep -size 0 \) \) -print -quit)" ]] \
    && [[ -z "$(find "$1" -mindepth 1 ! -type f ! -type d -print -quit)" ]]
}

command="${1:?command required}"
shift
case "$command" in
  inspect-target)
    d="${1:?}"
    [[ -f "$d/.bestar-data-root" ]] || fail CLOUD_DATA_ROOT_NOT_MOUNTED "marker missing"
    while IFS= read -r entry; do
      [[ -n "$entry" ]] || continue
      case " $ALLOWED_TOP " in
        *" $entry "*) ;;
        *) fail MIGRATION_TARGET_UNKNOWN_DATA "unexpected entry in the data root" ;;
      esac
    done < <(ls -A "$d")
    [[ -d "$d/postgres" && -d "$d/storage" ]] || fail CLOUD_DATA_ROOT_NOT_INITIALIZED
    [[ -z "$(ls -A "$d/postgres")" ]] || fail MIGRATION_TARGET_NOT_EMPTY "postgres/ already holds a database"
    storage_is_scaffold "$d/storage" || fail MIGRATION_TARGET_NOT_EMPTY "storage/ holds files"
    if [[ -d "$d/migration/staging" && -n "$(ls -A "$d/migration/staging")" ]]; then
      fail MIGRATION_TARGET_NOT_EMPTY "a previous import left migration/staging"
    fi
    echo "target data root: initial state"
    ;;

  install-storage)
    d="${1:?}"
    src="$d/migration/staging/storage"
    [[ -d "$src" ]] || fail MIGRATION_TARGET_STAGING_MISSING
    storage_is_scaffold "$d/storage" || fail MIGRATION_TARGET_NOT_EMPTY "storage/ holds files"
    # The scaffold (.gitkeep files written by cloud-data-root-init.sh) is not
    # data; the source archive brings its own layout.
    find "$d/storage" -mindepth 1 -depth \( -type f -name .gitkeep -size 0 -delete \) -o \( -type d -empty -delete \)
    [[ -z "$(ls -A "$d/storage")" ]] || fail MIGRATION_TARGET_NOT_EMPTY "storage/ scaffold removal"
    find "$src" -mindepth 1 -maxdepth 1 -exec mv -t "$d/storage/" {} +
    rmdir "$src" "$d/migration/staging"
    echo "storage installed"
    ;;

  verify-storage)
    parent="${1:?}" manifest="${2:?}"
    tmp="$(mktemp)"
    storage_inventory "$parent" "$tmp"
    jq -e --slurpfile m "$manifest" '(map(.path) | sort) == ($m[0].storage.files | map(.path) | sort)' "$tmp" >/dev/null \
      || fail CLOUD_RESTORE_STORAGE_FILESET_MISMATCH
    jq -e --slurpfile m "$manifest" 'sort_by(.path) == ($m[0].storage.files | sort_by(.path))' "$tmp" >/dev/null \
      || fail CLOUD_RESTORE_STORAGE_HASH_MISMATCH
    echo "storage verified files=$(jq length "$tmp")"
    rm -f "$tmp"
    ;;

  keygen)
    dir="${1:?}"
    [[ ! -e "$dir/identity" ]] || { age-keygen -y "$dir/identity"; exit 0; }
    umask 077
    age-keygen -o "$dir/identity" 2>/dev/null || fail MIGRATION_KEYGEN_FAILED
    age-keygen -y "$dir/identity" >"$dir/recipient.txt"
    if [[ -n "${2:-}" ]]; then chown "$2:$3" "$dir/identity" "$dir/recipient.txt"; fi
    chmod 0600 "$dir/identity" 2>/dev/null || true
    chmod 0644 "$dir/recipient.txt" 2>/dev/null || true
    cat "$dir/recipient.txt"
    ;;

  remove)
    for path in "$@"; do
      case "$path" in
        /d/migration/* | /w/*) rm -rf -- "$path" ;;
        *) fail MIGRATION_REMOVE_PATH_REFUSED ;;
      esac
    done
    ;;

  *)
    fail MIGRATION_DATA_COMMAND_UNKNOWN "$command"
    ;;
esac
