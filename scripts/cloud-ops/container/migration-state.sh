#!/usr/bin/env bash
# migration-state.sh <command> (PUBLIC-DEPLOY-08, scripts/cloud-migration.sh)
#
# A "state" is the fingerprint of one recovery point: per-table row counts,
# applied migrations, the PostgreSQL tuple write counter, the latest
# created_at/updated_at/occurred_at per table and the storage/ inventory hash.
# It never contains row data, file names, secrets or personal information.
#
#   build                          /in/*.tsv|txt + /src/storage (ro) -> state JSON on stdout
#   compare A B CODE               A and B describe the same recovery point, else fail CODE
#   inventory-matches STATE FILES CODE
#                                  a storage inventory (backup-storage.sh) belongs to STATE
#   summary STATE                  one line: counts, sizes and Edmonton times
#   number STATE FILTER            one jq number/string from STATE
#   verify-manifest MANIFEST STATE target-verify: the running target equals the manifest
#   assess BASELINE CURRENT        rollback assessment lines (ROLLBACK_SIGNAL/ROLLBACK_ASSESS)
source /ops/common.sh

STATE_FORMAT="bestar-migration-state/v1"

edm_or_none() { # epoch-with-fraction|null -> Edmonton ISO or "none"
  if [[ -z "$1" || "$1" == null ]]; then
    echo none
  else
    edmonton_iso "${1%%.*}"
  fi
}

command="${1:?command required}"
shift
case "$command" in
  build)
    work="$(mktemp -d)"
    for f in tables.tsv migrations.txt latest.tsv counter.txt dbsize.txt; do
      [[ -f "/in/$f" ]] || fail MIGRATION_STATE_INPUT_MISSING "$f"
      tr -d '\r' <"/in/$f" >"$work/$f"
    done
    [[ -d /src/storage ]] || fail MIGRATION_STATE_STORAGE_MISSING
    storage_inventory /src "$work/files.json" || fail MIGRATION_STATE_STORAGE_INVENTORY_FAILED
    inventory_sha="$(jq -cS . "$work/files.json" | sha256sum | cut -d' ' -f1)"
    epoch="${CAPTURED_EPOCH:?CAPTURED_EPOCH required}"
    jq -n \
      --arg format "$STATE_FORMAT" \
      --arg utc "$(utc_iso "$epoch")" \
      --arg edmonton "$(edmonton_iso "$epoch")" \
      --rawfile tables "$work/tables.tsv" \
      --rawfile migrations "$work/migrations.txt" \
      --rawfile latest "$work/latest.tsv" \
      --rawfile counter "$work/counter.txt" \
      --rawfile dbsize "$work/dbsize.txt" \
      --slurpfile files "$work/files.json" \
      --arg inventorySha "$inventory_sha" '
      ($latest | split("\n") | map(select(length > 0) | split("\t")
         | {table: .[0], column: .[1],
            epoch: (if (.[2] // "") == "" then null else (.[2] | tonumber) end)})) as $l
      | {
          format: $format,
          capturedAtUtc: $utc,
          capturedAtEdmonton: $edmonton,
          tables: ($tables | split("\n") | map(select(length > 0) | split("\t")
                   | {name: .[0], rows: (.[1] | tonumber)})),
          migrations: ($migrations | split("\n") | map(select(length > 0))),
          writeCounter: ($counter | gsub("\\s"; "") | tonumber),
          databaseBytes: ($dbsize | gsub("\\s"; "") | tonumber),
          latest: $l,
          latestBusinessEpoch: ([$l[].epoch | select(. != null)] | max),
          latestScanEpoch: ([$l[] | select(.table == "pallet_events") | .epoch | select(. != null)] | max),
          latestAuditEpoch: ([$l[] | select(.table | test("audit_events$")) | .epoch | select(. != null)] | max),
          storage: {
            fileCount: ($files[0] | length),
            totalBytes: ($files[0] | map(.bytes) | add // 0),
            inventorySha256: $inventorySha
          }
        }' || fail MIGRATION_STATE_BUILD_FAILED
    rm -rf "$work"
    ;;

  compare)
    a="${1:?}" b="${2:?}" code="${3:?}"
    jq -e --arg f "$STATE_FORMAT" '.format == $f' "$a" >/dev/null || fail MIGRATION_STATE_INVALID
    jq -e --arg f "$STATE_FORMAT" '.format == $f' "$b" >/dev/null || fail MIGRATION_STATE_INVALID
    changed="$(jq -rn --slurpfile a "$a" --slurpfile b "$b" '
      def key: {tables: (.tables | sort_by(.name)), migrations, writeCounter,
                latest: (.latest | sort_by(.table, .column)), storage};
      ($a[0] | key) as $x | ($b[0] | key) as $y
      | [("tables", "migrations", "writeCounter", "latest", "storage") as $k
         | select($x[$k] != $y[$k]) | $k] | join(",")')"
    if [[ -n "$changed" ]]; then
      tables="$(jq -rn --slurpfile a "$a" --slurpfile b "$b" '
        [($a[0].tables + $b[0].tables) | map(.name) | unique[] as $n
         | select(($a[0].tables[] | select(.name == $n) | .rows) != ($b[0].tables[] | select(.name == $n) | .rows))
         | $n] | length')"
      fail "$code" "changed=$changed tables_with_other_row_count=$tables"
    fi
    ;;

  inventory-matches)
    state="${1:?}" files="${2:?}" code="${3:?}"
    actual="$(jq -cS . "$files" | sha256sum | cut -d' ' -f1)"
    [[ "$actual" == "$(jq -r .storage.inventorySha256 "$state")" ]] || fail "$code" "storage inventory differs"
    ;;

  summary)
    state="${1:?}"
    read -r business scan audit < <(jq -r '[.latestBusinessEpoch, .latestScanEpoch, .latestAuditEpoch] | map(tostring) | join(" ")' "$state")
    jq -r '"tables=\(.tables | length) rows=\(.tables | map(.rows) | add // 0) migrations=\(.migrations | length) latest_migration=\(.migrations | last // "none") storage_files=\(.storage.fileCount) storage_bytes=\(.storage.totalBytes) database_bytes=\(.databaseBytes) captured_at_edmonton=\(.capturedAtEdmonton)"' "$state"
    echo "latest_business_write_edmonton=$(edm_or_none "$business") latest_scan_event_edmonton=$(edm_or_none "$scan") latest_audit_event_edmonton=$(edm_or_none "$audit")"
    ;;

  number)
    jq -r "${2:?}" "${1:?}"
    ;;

  verify-manifest)
    manifest="${1:?}" state="${2:?}"
    jq -e --slurpfile s "$state" '
      .postgres.migrations as $m
      | ($s[0].migrations[0:($m | length)]) == $m' "$manifest" >/dev/null \
      || fail MIGRATION_VERIFY_MIGRATIONS_MISMATCH
    if jq -e --slurpfile s "$state" '.postgres.migrations == $s[0].migrations' "$manifest" >/dev/null; then
      jq -e --slurpfile s "$state" '
        (.postgres.tables | sort_by(.name)) == ($s[0].tables | sort_by(.name))' "$manifest" >/dev/null \
        || fail MIGRATION_VERIFY_ROW_COUNT_MISMATCH
      echo "rows compared with the manifest: equal"
    else
      # The target applied migrations newer than the recovery point; the exact
      # row comparison was done by target-import before any migration ran.
      echo "MIGRATION_VERIFY_NOTE:TARGET_HAS_NEWER_MIGRATIONS (rows were compared before migrations)"
    fi
    manifest_inventory="$(jq -cS '.storage.files' "$manifest" | sha256sum | cut -d' ' -f1)"
    [[ "$manifest_inventory" == "$(jq -r .storage.inventorySha256 "$state")" ]] \
      || fail MIGRATION_VERIFY_STORAGE_MISMATCH
    jq -r '"storage compared with the manifest: equal files=\(.storage.fileCount)"' "$state"
    ;;

  assess)
    base="${1:?}" cur="${2:?}"
    changed_tables="$(jq -rn --slurpfile a "$base" --slurpfile b "$cur" '
      [($a[0].tables + $b[0].tables) | map(.name) | unique[] as $n
       | select(([$a[0].tables[] | select(.name == $n) | .rows] | first) != ([$b[0].tables[] | select(.name == $n) | .rows] | first))
       | $n] | length')"
    delta="$(jq -rn --slurpfile a "$base" --slurpfile b "$cur" '$b[0].writeCounter - $a[0].writeCounter')"
    storage_changed="$(jq -rn --slurpfile a "$base" --slurpfile b "$cur" '$a[0].storage != $b[0].storage')"
    writes=false
    (( changed_tables > 0 )) && writes=true
    [[ "$delta" != 0 ]] && writes=true
    [[ "$storage_changed" == true ]] && writes=true
    echo "ROLLBACK_SIGNAL:ROW_COUNTS changed_tables=$changed_tables"
    if (( delta < 0 )); then
      echo "ROLLBACK_SIGNAL:WRITE_COUNTER STATS_RESET (treated as writes: cannot prove none)"
    else
      echo "ROLLBACK_SIGNAL:WRITE_COUNTER delta=$delta"
    fi
    for pair in latestBusinessEpoch:LATEST_BUSINESS_WRITE latestScanEpoch:LATEST_SCAN_EVENT latestAuditEpoch:LATEST_AUDIT_EVENT; do
      field="${pair%%:*}" label="${pair#*:}"
      b="$(jq -r ".$field | tostring" "$base")"
      c="$(jq -r ".$field | tostring" "$cur")"
      newer="$(jq -rn --argjson b "$b" --argjson c "$c" '($c // 0) > ($b // 0)')"
      [[ "$newer" == true ]] && writes=true
      echo "ROLLBACK_SIGNAL:$label baseline_edmonton=$(edm_or_none "$b") current_edmonton=$(edm_or_none "$c") newer=$newer"
    done
    jq -rn --slurpfile a "$base" --slurpfile b "$cur" \
      '"ROLLBACK_SIGNAL:STORAGE files_baseline=\($a[0].storage.fileCount) files_current=\($b[0].storage.fileCount) changed=\($a[0].storage != $b[0].storage)"'
    echo "baseline_captured_at_edmonton=$(jq -r .capturedAtEdmonton "$base") current_captured_at_edmonton=$(jq -r .capturedAtEdmonton "$cur")"
    if [[ "$writes" == true ]]; then
      echo "ROLLBACK_ASSESS:CLOUD_WRITES_DETECTED"
    else
      echo "ROLLBACK_ASSESS:CLOUD_WRITES_NONE"
    fi
    ;;

  *)
    fail MIGRATION_STATE_COMMAND_UNKNOWN "$command"
    ;;
esac
