#!/usr/bin/env bash
# s3.sh <command>: S3-compatible off-site copy through rclone.
# Remote "offsite" is configured only from the environment:
#   S3_ENDPOINT, S3_BUCKET, S3_PREFIX, optional S3_REGION, and the credentials
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY passed with `docker run --env-file`
#   from the secret file (never on the command line, never logged).
source /ops/common.sh

[[ -n "${S3_ENDPOINT:-}" && -n "${S3_BUCKET:-}" ]] || fail CLOUD_OFFSITE_S3_CONFIG_MISSING
[[ -n "${AWS_ACCESS_KEY_ID:-}" && -n "${AWS_SECRET_ACCESS_KEY:-}" ]] || fail CLOUD_OFFSITE_S3_CREDENTIALS_MISSING
export RCLONE_CONFIG_OFFSITE_TYPE=s3
export RCLONE_CONFIG_OFFSITE_PROVIDER=Other
export RCLONE_CONFIG_OFFSITE_ENV_AUTH=true
export RCLONE_CONFIG_OFFSITE_ENDPOINT="$S3_ENDPOINT"
export RCLONE_CONFIG_OFFSITE_REGION="${S3_REGION:-auto}"
export RCLONE_CONFIG_OFFSITE_FORCE_PATH_STYLE=true
export RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET=true
export RCLONE_CONFIG=/dev/null
prefix="${S3_PREFIX:-bestar-backups}"
prefix="${prefix%/}"
remote="offsite:$S3_BUCKET/$prefix"
rc() { rclone --log-level ERROR --retries 3 "$@"; }

# Complete remote sets, newest first.
list_complete() {
  rc lsf -R --files-only --include '*/COMPLETE' "$remote" 2>/dev/null \
    | sed -n 's#^\(bestar-backup-[0-9TZ]*\)/COMPLETE$#\1#p' | sort -r
}

command="${1:?command required}"
case "$command" in
  upload)
    id="${2:?id required}"
    [[ -f "/set/COMPLETE" ]] || fail CLOUD_BACKUP_SET_INCOMPLETE "$id"
    # COMPLETE is copied last so a remote set is never visible half-written.
    rc copy /set "$remote/$id" --exclude OFFSITE_CONFIRMED --exclude COMPLETE \
      || fail CLOUD_OFFSITE_UPLOAD_FAILED
    rc copy /set "$remote/$id" --include COMPLETE || fail CLOUD_OFFSITE_UPLOAD_FAILED
    rc check /set "$remote/$id" --one-way --download --exclude OFFSITE_CONFIRMED \
      >/dev/null 2>&1 || fail CLOUD_OFFSITE_VERIFY_FAILED
    echo "uploaded and verified $id"
    ;;

  list)
    list_complete
    ;;

  prune)
    keep="${2:?keep required}"
    protect="${3:?protected id required}"
    [[ "$keep" =~ ^[0-9]+$ && "$keep" -ge 1 ]] || fail CLOUD_BACKUP_RETENTION_INVALID offsite
    mapfile -t remote_sets < <(list_complete)
    # Never prune unless the set just uploaded and verified is listed and kept.
    kept=("${remote_sets[@]:0:keep}")
    grep -qx "$protect" <<<"$(printf '%s\n' "${kept[@]}")" || fail CLOUD_OFFSITE_PRUNE_UNSAFE
    for old in "${remote_sets[@]:keep}"; do
      rc purge "$remote/$old" || fail CLOUD_OFFSITE_PRUNE_FAILED
      echo "pruned remote $old"
    done
    echo "remote sets kept=${#kept[@]}"
    ;;

  download)
    id="${2:?id required}"
    rc copy "$remote/$id" "/dest/$id" || fail CLOUD_OFFSITE_DOWNLOAD_FAILED
    ;;

  *)
    fail CLOUD_OFFSITE_COMMAND_UNKNOWN "$command"
    ;;
esac
