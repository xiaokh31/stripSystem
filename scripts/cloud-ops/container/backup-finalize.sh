#!/usr/bin/env bash
# backup-finalize.sh: build the manifest of one recovery point, encrypt it,
# write the plaintext index (no paths, names or secrets), SHA256SUMS and the
# COMPLETE marker last. Inputs come from /out/.meta (written by the earlier
# steps of the same run) and the environment set by scripts/cloud-backup.sh.
source /ops/common.sh

meta=/out/.meta
for required in tables.tsv migrations.txt storage-files.json \
  postgres.sql.sha256 postgres.sql.bytes storage.tar.gz.sha256 storage.tar.gz.bytes; do
  [[ -f "$meta/$required" ]] || fail CLOUD_BACKUP_FINALIZE_INPUT_MISSING "$required"
done
[[ -f /out/postgres.sql.age && -f /out/storage.tar.gz.age ]] || fail CLOUD_BACKUP_FINALIZE_INPUT_MISSING "ciphertext"

created_utc="$(utc_iso "$CREATED_EPOCH")"
created_edmonton="$(edmonton_iso "$CREATED_EPOCH")"

jq -n \
  --arg format "$MANIFEST_FORMAT" \
  --arg backupId "$BACKUP_ID" \
  --arg createdAtUtc "$created_utc" \
  --arg createdAtEdmonton "$created_edmonton" \
  --arg gitCommit "$GIT_COMMIT" \
  --argjson gitDirty "$GIT_DIRTY" \
  --arg composeProject "$COMPOSE_PROJECT" \
  --argjson quiesced "$QUIESCED" \
  --arg pgVersion "$PG_SERVER_VERSION" \
  --arg pgDatabase "$PG_DATABASE" \
  --rawfile tables "$meta/tables.tsv" \
  --rawfile migrations "$meta/migrations.txt" \
  --slurpfile files "$meta/storage-files.json" \
  --arg dumpSha "$(cat "$meta/postgres.sql.sha256")" \
  --argjson dumpBytes "$(cat "$meta/postgres.sql.bytes")" \
  --arg archiveSha "$(cat "$meta/storage.tar.gz.sha256")" \
  --argjson archiveBytes "$(cat "$meta/storage.tar.gz.bytes")" '
  {
    format: $format,
    backupId: $backupId,
    createdAtUtc: $createdAtUtc,
    createdAtEdmonton: $createdAtEdmonton,
    timeZone: "America/Edmonton",
    gitCommit: $gitCommit,
    gitDirty: $gitDirty,
    composeProject: $composeProject,
    writersQuiesced: $quiesced,
    postgres: {
      serverVersion: $pgVersion,
      database: $pgDatabase,
      migrations: ($migrations | split("\n") | map(select(length > 0))),
      tables: ($tables | split("\n") | map(select(length > 0) | split("\t")
               | {name: .[0], rows: (.[1] | tonumber)})),
      dump: {file: "postgres.sql", encryptedFile: "postgres.sql.age",
             bytes: $dumpBytes, sha256: $dumpSha}
    },
    storage: {
      archive: {file: "storage.tar.gz", encryptedFile: "storage.tar.gz.age",
                bytes: $archiveBytes, sha256: $archiveSha},
      fileCount: ($files[0] | length),
      totalBytes: ($files[0] | map(.bytes) | add // 0),
      files: $files[0]
    }
  }' >"$meta/manifest.json" || fail CLOUD_BACKUP_MANIFEST_FAILED

age -R /keys/recipients -o /out/manifest.json.age "$meta/manifest.json" \
  || fail CLOUD_BACKUP_ENCRYPT_FAILED manifest.json

# Plaintext index: counts, sizes and hashes only. It lets check-cloud-backups.sh
# and the puller judge freshness and size without any private key.
jq '{
    format: "'"$BACKUP_FORMAT"'",
    backupId, createdAtUtc, createdAtEdmonton, gitCommit,
    migrationCount: (.postgres.migrations | length),
    latestMigration: (.postgres.migrations | last),
    tableCount: (.postgres.tables | length),
    totalRows: (.postgres.tables | map(.rows) | add // 0),
    postgresDumpBytes: .postgres.dump.bytes,
    storageArchiveBytes: .storage.archive.bytes,
    storageFileCount: .storage.fileCount,
    storageTotalBytes: .storage.totalBytes
  }' "$meta/manifest.json" >/out/index.json || fail CLOUD_BACKUP_MANIFEST_FAILED

# The plaintext manifest and every intermediate file are removed before the
# set is published; only ciphertext, the index and checksums remain.
rm -f "${meta:?}"/*
rmdir "$meta"

(cd /out && sha256sum "${BACKUP_SET_FILES[@]}" >SHA256SUMS)
printf '%s\n' "$BACKUP_ID" >/out/COMPLETE
# HOST_UID is empty for a Windows Git Bash host (PUBLIC-DEPLOY-08 source
# export): Docker Desktop bind mounts of Windows folders follow NTFS ACLs, not
# POSIX owners and modes.
if [[ -n "${HOST_UID:-}" ]]; then
  chown -R "$HOST_UID:$HOST_GID" /out
  chmod 0700 /out
  chmod 0600 /out/*
fi
echo "finalized $BACKUP_ID"
