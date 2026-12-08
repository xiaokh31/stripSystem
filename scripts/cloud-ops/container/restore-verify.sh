#!/usr/bin/env bash
# restore-verify.sh <step>: decrypt and verify one backup set for the restore
# drill. Mounts: /set (backup set, read-only), /keys/identity (private key,
# read-only, only on the restoring machine), /work (drill work dir),
# /target (drill data root). Every mismatch fails with a stable code.
source /ops/common.sh

step="${1:?step required}"
manifest=/work/manifest.json

decrypt() {
  age -d -i /keys/identity -o "$2" "$1" 2>/dev/null || fail CLOUD_RESTORE_DECRYPT_FAILED "$(basename "$1")"
}

case "$step" in
  manifest)
    [[ -s /keys/identity ]] || fail CLOUD_RESTORE_IDENTITY_MISSING
    decrypt /set/manifest.json.age "$manifest"
    jq -e --arg f "$MANIFEST_FORMAT" --slurpfile idx /set/index.json '
      .format == $f and .backupId == $idx[0].backupId
      and .postgres.dump.sha256 != null and .storage.archive.sha256 != null
    ' "$manifest" >/dev/null || fail CLOUD_RESTORE_MANIFEST_INVALID
    jq -r '"manifest backupId=\(.backupId) createdAtEdmonton=\(.createdAtEdmonton) tables=\(.postgres.tables|length) migrations=\(.postgres.migrations|length) files=\(.storage.fileCount)"' "$manifest"
    ;;

  storage)
    archive=/work/storage.tar.gz
    decrypt /set/storage.tar.gz.age "$archive"
    [[ "$(sha256sum "$archive" | cut -d' ' -f1)" == "$(jq -r .storage.archive.sha256 "$manifest")" ]] \
      || { rm -f "$archive"; fail CLOUD_RESTORE_ARCHIVE_HASH_MISMATCH; }
    # Only regular files and directories under storage/; no absolute path,
    # no "..", no links or devices.
    listing="$(tar -tzf "$archive")" || { rm -f "$archive"; fail CLOUD_RESTORE_ARCHIVE_UNSAFE "unreadable"; }
    types="$(tar -tvzf "$archive" | awk '{print substr($1,1,1)}' | sort -u | tr -d '\n')"
    if [[ -n "${types//[-d]/}" ]]; then
      rm -f "$archive"; fail CLOUD_RESTORE_ARCHIVE_UNSAFE "entry type"
    fi
    if [[ -n "$(grep -Ev '^storage(/|$)' <<<"$listing" || true)" ]]; then
      rm -f "$archive"; fail CLOUD_RESTORE_ARCHIVE_UNSAFE "outside storage/"
    fi
    if grep -Eq '(^/|(^|/)\.\.(/|$))' <<<"$listing"; then
      rm -f "$archive"; fail CLOUD_RESTORE_ARCHIVE_UNSAFE "path traversal"
    fi
    [[ ! -e /target/storage ]] || fail CLOUD_RESTORE_TARGET_NOT_EMPTY storage
    tar -xzf "$archive" -C /target --no-same-owner || fail CLOUD_RESTORE_ARCHIVE_EXTRACT_FAILED
    rm -f "$archive"
    storage_inventory /target /work/restored-files.json
    if ! jq -e --slurpfile m "$manifest" \
      '(map(.path) | sort) == ($m[0].storage.files | map(.path) | sort)' \
      /work/restored-files.json >/dev/null; then
      fail CLOUD_RESTORE_STORAGE_FILESET_MISMATCH
    fi
    if ! jq -e --slurpfile m "$manifest" \
      'sort_by(.path) == ($m[0].storage.files | sort_by(.path))' \
      /work/restored-files.json >/dev/null; then
      fail CLOUD_RESTORE_STORAGE_HASH_MISMATCH
    fi
    echo "storage verified files=$(jq length /work/restored-files.json)"
    ;;

  archive)
    # Decrypt and verify the storage archive without extracting it (export for
    # scripts/restore-storage.sh on another host, e.g. the Windows fallback).
    decrypt /set/storage.tar.gz.age /work/storage.tar.gz
    chmod 0644 /work/storage.tar.gz
    [[ "$(sha256sum /work/storage.tar.gz | cut -d' ' -f1)" == "$(jq -r .storage.archive.sha256 "$manifest")" ]] \
      || { rm -f /work/storage.tar.gz; fail CLOUD_RESTORE_ARCHIVE_HASH_MISMATCH; }
    echo "archive verified bytes=$(stat -c %s /work/storage.tar.gz)"
    ;;

  dump)
    decrypt /set/postgres.sql.age /work/postgres.sql
    chmod 0644 /work/postgres.sql
    [[ "$(sha256sum /work/postgres.sql | cut -d' ' -f1)" == "$(jq -r .postgres.dump.sha256 "$manifest")" ]] \
      || { rm -f /work/postgres.sql; fail CLOUD_RESTORE_DUMP_HASH_MISMATCH; }
    echo "dump verified bytes=$(stat -c %s /work/postgres.sql)"
    ;;

  compare-db)
    jq -e --rawfile m /work/restored-migrations.txt \
      '.postgres.migrations == ($m | split("\n") | map(select(length > 0)))' \
      "$manifest" >/dev/null || fail CLOUD_RESTORE_MIGRATIONS_MISMATCH
    jq -e --rawfile t /work/restored-tables.tsv '
      (.postgres.tables | sort_by(.name))
      == ($t | split("\n") | map(select(length > 0) | split("\t")
             | {name: .[0], rows: (.[1] | tonumber)}) | sort_by(.name))
    ' "$manifest" >/dev/null || fail CLOUD_RESTORE_ROW_COUNT_MISMATCH
    jq -r '"database verified tables=\(.postgres.tables|length) rows=\(.postgres.tables|map(.rows)|add) migrations=\(.postgres.migrations|length)"' "$manifest"
    ;;

  migrations-superset)
    # After the drill API starts it may apply migrations newer than the backup
    # (when the drill checkout is newer); the backup's list must be a prefix.
    jq -e --rawfile m /work/after-start-migrations.txt '
      ($m | split("\n") | map(select(length > 0))) as $after
      | .postgres.migrations as $before
      | ($after[0:($before | length)]) == $before
    ' "$manifest" >/dev/null || fail CLOUD_RESTORE_MIGRATIONS_MISMATCH "after start"
    ;;

  *)
    fail CLOUD_RESTORE_STEP_UNKNOWN "$step"
    ;;
esac
