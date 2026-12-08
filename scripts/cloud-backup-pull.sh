#!/usr/bin/env bash
# PUBLIC-DEPLOY-07 off-site pull of encrypted backup sets (default off-site
# mode: the office PC or the development Mac pulls; no cloud storage is paid).
# Runs on the pulling machine (macOS bash, Linux, or Git Bash on Windows with
# Docker Desktop). Only ciphertext, index.json and checksums are transferred;
# the private key is not needed to pull.
#
#   scripts/cloud-backup-pull.sh --source ssh:<ssh-host-alias>:<remote-backup-dir> --dest DIR
#   scripts/cloud-backup-pull.sh --source local:<backup-dir> --dest DIR          (mounted/copied disk; tests)
#   scripts/cloud-backup-pull.sh --source s3 --s3-env-file FILE --dest DIR       (optional S3 mode)
#   options: --keep N (local retention on DEST, default 30, minimum 1)
#
# Every pulled set is verified (COMPLETE + SHA256SUMS) before it is published
# in DEST. In ssh/local mode the VM then receives OFFSITE_CONFIRMED (bound to
# that set's SHA256SUMS), which is what allows the VM to prune the set later.
# The ssh host alias (for example through `cloudflared access ssh` or the OCI
# Bastion) lives in the operator's ~/.ssh/config, not in this repository.
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

source_spec=""
dest=""
keep=30
s3_env_file=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --source) source_spec="$2"; shift 2 ;;
    --dest) dest="${2%/}"; shift 2 ;;
    --keep) keep="$2"; shift 2 ;;
    --s3-env-file) s3_env_file="$2"; shift 2 ;;
    *) echo "Usage: $0 --source ssh:HOST:DIR|local:DIR|s3 --dest DIR [--keep N] [--s3-env-file FILE]" >&2; exit 64 ;;
  esac
done
[[ -n "$source_spec" && -n "$dest" ]] || ops_fail CLOUD_PULL_ARGUMENTS_MISSING
[[ "$keep" =~ ^[0-9]+$ && "$keep" -ge 1 ]] || ops_fail CLOUD_BACKUP_RETENTION_INVALID pull
mkdir -p "$dest" || ops_fail CLOUD_PULL_DEST_NOT_WRITABLE
chmod 0700 "$dest" 2>/dev/null || true
[[ -w "$dest" ]] || ops_fail CLOUD_PULL_DEST_NOT_WRITABLE
dest="$(cd "$dest" && pwd)"

mode="${source_spec%%:*}"
remote_dir=""
ssh_host=""
case "$mode" in
  local)
    remote_dir="${source_spec#local:}"
    ;;
  ssh)
    rest="${source_spec#ssh:}"
    ssh_host="${rest%%:*}"
    remote_dir="${rest#*:}"
    [[ "$ssh_host" =~ ^[A-Za-z0-9._@-]+$ ]] || ops_fail CLOUD_PULL_SOURCE_INVALID
    command -v ssh >/dev/null 2>&1 || ops_fail CLOUD_COMMAND_SSH_MISSING
    ;;
  s3)
    [[ -n "$s3_env_file" && -f "$s3_env_file" ]] || ops_fail CLOUD_OFFSITE_S3_CONFIG_MISSING
    ops_require_private_file "$s3_env_file" CLOUD_OFFSITE_S3_CREDENTIALS
    ;;
  *) ops_fail CLOUD_PULL_SOURCE_INVALID ;;
esac
if [[ "$mode" != s3 ]]; then
  # Remote paths are passed to a remote shell: allow only a plain path.
  [[ "$remote_dir" =~ ^/[A-Za-z0-9/._-]+$ ]] || ops_fail CLOUD_PULL_SOURCE_INVALID "remote dir"
  remote_dir="${remote_dir%/}"
fi

ops_ensure_tools

remote_sh() { # script: runs on the VM (ssh) or locally (local mode)
  if [[ "$mode" == ssh ]]; then
    ssh -o BatchMode=yes "$ssh_host" "$1"
  else
    bash -c "$1"
  fi
}

s3_run() {
  local network
  network="$(ops_env_file_value "$s3_env_file" CLOUD_BACKUP_S3_DOCKER_NETWORK)"
  ops_tools --network "${network:-bridge}" --env-file "$(ops_host_path "$s3_env_file")" "$@"
}

list_remote() {
  case "$mode" in
    s3) s3_run -- /ops/s3.sh list ;;
    *)
      remote_sh "cd '$remote_dir' && for d in bestar-backup-*; do [ -f \"\$d/COMPLETE\" ] && echo \"\$d\"; done; true" \
        || ops_fail CLOUD_PULL_SOURCE_UNREACHABLE
      ;;
  esac
}

verify_local_set() { # dir
  ops_tools -v "$(ops_host_path "$1"):/set:ro" -- /ops/verify-set.sh /set "$(basename "$1")" >/dev/null 2>&1
}

confirm_remote() { # id
  local sums_sha ack
  sums_sha="$(ops_sha256 "$dest/$1/SHA256SUMS")"
  ack="{\"mode\":\"pull\",\"confirmedAtUtc\":\"$(ops_utc_now)\",\"sha256sumsSha256\":\"$sums_sha\"}"
  printf '%s\n' "$ack" | remote_sh "umask 077 && cat > '$remote_dir/$1/OFFSITE_CONFIRMED.tmp' && mv '$remote_dir/$1/OFFSITE_CONFIRMED.tmp' '$remote_dir/$1/OFFSITE_CONFIRMED'" \
    || ops_fail CLOUD_PULL_CONFIRM_FAILED "$1"
}

pulled=0
present=0
remote_sets="$(list_remote)" || exit 1
for id in $remote_sets; do
  ops_is_set_id "$id" || continue
  if [[ -f "$dest/$id/COMPLETE" ]] && verify_local_set "$dest/$id"; then
    present=$((present + 1))
  else
    partial="$dest/.partial-$id"
    if [[ -d "$partial" ]]; then
      ops_tools -v "$(ops_host_path "$dest"):/d" -- bash -c 'rm -rf -- "/d/.partial-$1"' _ "$id" >/dev/null 2>&1 || true
    fi
    mkdir -m 0700 "$partial"
    ops_step "pulling $id"
    case "$mode" in
      s3)
        s3_run -v "$(ops_host_path "$partial"):/dest" -- /ops/s3.sh download "$id" >&2 \
          || ops_fail CLOUD_OFFSITE_DOWNLOAD_FAILED "$id"
        rm -f "$partial/$id/OFFSITE_CONFIRMED"
        ;;
      *)
        remote_sh "tar -C '$remote_dir' --exclude OFFSITE_CONFIRMED -cf - '$id'" | tar -xf - -C "$partial" \
          || ops_fail CLOUD_PULL_TRANSFER_FAILED "$id"
        ;;
    esac
    verify_local_set "$partial/$id" || ops_fail CLOUD_BACKUP_CHECKSUM_MISMATCH "$id"
    if [[ -d "$dest/$id" ]]; then
      ops_fail CLOUD_PULL_DEST_CONFLICT "$id exists but does not verify; move it aside manually"
    fi
    mv "$partial/$id" "$dest/$id"
    rmdir "$partial"
    pulled=$((pulled + 1))
  fi
  # Idempotent: (re)confirm every verified copy back to the VM.
  [[ "$mode" == s3 ]] || confirm_remote "$id"
done

# Local retention on DEST: keep the newest N verified sets. N >= 1 and the
# newest set is never pruned, so the last off-site copy always stays.
index=0
pruned=0
for id in $(ls -1 "$dest" | grep -E '^bestar-backup-[0-9]{8}T[0-9]{6}Z$' | sort -r); do
  [[ -f "$dest/$id/COMPLETE" ]] || continue
  index=$((index + 1))
  (( index <= keep )) && continue
  rm -f "$dest/$id/COMPLETE"
  (cd "$dest/$id" && rm -f postgres.sql.age storage.tar.gz.age manifest.json.age index.json SHA256SUMS OFFSITE_CONFIRMED)
  rmdir "$dest/$id" 2>/dev/null || echo "CLOUD_BACKUP_PRUNE_LEFTOVER id=$id" >&2
  pruned=$((pruned + 1))
done

echo "CLOUD_BACKUP_PULL:PASS pulled=$pulled already_present=$present pruned=$pruned"
