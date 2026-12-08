#!/usr/bin/env bash
# check-sets.sh: evaluate backup sets under /backups (read-only) and print one
# JSON line per check. Alerts carry only stable codes and numbers (no path,
# name, domain, address or secret). Exit 0 ok, 1 when any check alerts.
#
# Environment: NOW_EPOCH, MAX_AGE_HOURS, CHECK_OFFSITE (true|false),
# OFFSITE_MAX_AGE_HOURS, MAX_DROP_PERCENT.
source /ops/common.sh

now="${NOW_EPOCH:-$(date +%s)}"
failed=0

emit() { # check code severity value threshold unit
  jq -nc --arg check "$1" --arg code "$2" --arg severity "$3" \
    --argjson value "$4" --argjson threshold "$5" --arg unit "$6" \
    '{event:"bestar_cloud_check", check:$check, code:$code, severity:$severity,
      value:$value, threshold:$threshold, unit:$unit}'
  [[ "$3" == ok ]] || failed=1
}

mapfile -t sets < <(find /backups -mindepth 1 -maxdepth 1 -type d -name 'bestar-backup-*' \
  -exec test -f '{}/COMPLETE' ';' -printf '%f\n' | sort -r)

if (( ${#sets[@]} == 0 )); then
  emit backup_freshness CLOUD_BACKUP_MISSING critical null "$MAX_AGE_HOURS" hours
  [[ "$CHECK_OFFSITE" == true ]] && emit offsite_copy CLOUD_BACKUP_OFFSITE_MISSING critical null "$OFFSITE_MAX_AGE_HOURS" hours
  exit 1
fi

set_epoch() { date -u -d "$(jq -r .createdAtUtc "/backups/$1/index.json")" +%s; }
age_hours() { echo $(( (now - $1 + 3599) / 3600 )); }

latest="${sets[0]}"
if ! /ops/verify-set.sh "/backups/$latest" >/dev/null 2>&1; then
  emit backup_integrity CLOUD_BACKUP_CHECKSUM_MISMATCH critical null null none
else
  emit backup_integrity CLOUD_BACKUP_INTEGRITY_OK ok null null none
fi

latest_age="$(age_hours "$(set_epoch "$latest")")"
if (( latest_age > MAX_AGE_HOURS )); then
  emit backup_freshness CLOUD_BACKUP_STALE critical "$latest_age" "$MAX_AGE_HOURS" hours
else
  emit backup_freshness CLOUD_BACKUP_FRESH ok "$latest_age" "$MAX_AGE_HOURS" hours
fi

if [[ "$CHECK_OFFSITE" == true ]]; then
  confirmed=""
  for s in "${sets[@]}"; do
    ack="/backups/$s/OFFSITE_CONFIRMED"
    [[ -f "$ack" ]] || continue
    sums_sha="$(sha256sum "/backups/$s/SHA256SUMS" | cut -d' ' -f1)"
    if jq -e --arg h "$sums_sha" '.sha256sumsSha256 == $h' "$ack" >/dev/null 2>&1; then
      confirmed="$s"
      break
    fi
  done
  if [[ -z "$confirmed" ]]; then
    emit offsite_copy CLOUD_BACKUP_OFFSITE_MISSING critical null "$OFFSITE_MAX_AGE_HOURS" hours
  else
    offsite_age="$(age_hours "$(set_epoch "$confirmed")")"
    if (( offsite_age > OFFSITE_MAX_AGE_HOURS )); then
      emit offsite_copy CLOUD_BACKUP_OFFSITE_STALE critical "$offsite_age" "$OFFSITE_MAX_AGE_HOURS" hours
    else
      emit offsite_copy CLOUD_BACKUP_OFFSITE_CONFIRMED ok "$offsite_age" "$OFFSITE_MAX_AGE_HOURS" hours
    fi
  fi
fi

if (( ${#sets[@]} >= 2 )); then
  size_of() { jq '.postgresDumpBytes + .storageArchiveBytes' "/backups/$1/index.json"; }
  latest_size="$(size_of "$latest")"
  previous_size="$(size_of "${sets[1]}")"
  # Percent of the previous plaintext size that the latest backup still has.
  kept_percent=$(( previous_size > 0 ? latest_size * 100 / previous_size : 100 ))
  if (( kept_percent < 100 - MAX_DROP_PERCENT )); then
    emit backup_size CLOUD_BACKUP_SIZE_DROP warning "$kept_percent" "$((100 - MAX_DROP_PERCENT))" percent_of_previous
  else
    emit backup_size CLOUD_BACKUP_SIZE_OK ok "$kept_percent" "$((100 - MAX_DROP_PERCENT))" percent_of_previous
  fi
  latest_files="$(jq .storageFileCount "/backups/$latest/index.json")"
  previous_files="$(jq .storageFileCount "/backups/${sets[1]}/index.json")"
  if (( latest_files < previous_files )); then
    emit backup_size CLOUD_BACKUP_FILE_COUNT_DROP warning "$latest_files" "$previous_files" files
  fi
fi

exit "$failed"
