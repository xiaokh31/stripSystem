#!/usr/bin/env bash
# AMZ-POD-03 verification on two disposable databases (never the live one):
#   1. empty database: every migration applies; schema drift is reported.
#   2. copy of the local database with real history: the database is rolled
#      back to the pre-AMZ-POD-03 shape, the migration is applied on existing
#      rows, then the backfill CLI runs dry-run, apply, apply. Snapshots of
#      every non-shipment column must be identical and the second apply must
#      write 0 lines.
# Output: test-results/amz-pod-03/backfill-verification.txt (counts only).

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose_file="$repo_root/infra/docker/compose.local.yml"
run_id="$(date -u +%Y%m%dT%H%M%SZ)$$"
empty_db="amz_pod_03_empty_$(printf '%s' "$run_id" | tr -cd 'A-Za-z0-9' | cut -c1-30)"
data_db="amz_pod_03_data_$(printf '%s' "$run_id" | tr -cd 'A-Za-z0-9' | cut -c1-30)"
migration="20261210120000_container_line_shipment_fields"
out_dir="$repo_root/test-results/amz-pod-03"
summary="$out_dir/backfill-verification.txt"
runtime_dir="$(mktemp -d "${TMPDIR:-/tmp}/amz-pod-03.XXXXXX")"

case "$empty_db:$data_db" in
  amz_pod_03_empty_*:amz_pod_03_data_*) ;;
  *) echo "AMZ-POD-03 verifier target validation failed." >&2; exit 1 ;;
esac

dc() { docker compose -f "$compose_file" "$@"; }

cleanup() {
  status=$?
  trap - EXIT
  set +e
  for db in "$empty_db" "$data_db"; do
    dc exec -T postgres sh -c 'dropdb --if-exists --force -U "$POSTGRES_USER" "$1"' sh "$db" >/dev/null 2>&1
  done
  find "$runtime_dir" -depth -type f -delete
  find "$runtime_dir" -depth -type d -empty -delete
  exit "$status"
}
trap cleanup EXIT

api_in() {
  local db="$1"; shift
  dc exec -T api sh -lc '
    db="$1"; shift
    base="${DATABASE_URL%%\?*}"; query="${DATABASE_URL#*\?}"
    if [ "$query" = "$DATABASE_URL" ]; then query=""; else query="?$query"; fi
    DATABASE_URL="${base%/*}/$db$query" "$@"
  ' sh "$db" "$@"
}

psql_in() {
  local db="$1"; shift
  dc exec -T postgres psql -X -q -At -v ON_ERROR_STOP=1 -U bestar -d "$db" "$@"
}

snapshot() {
  psql_in "$data_db" <<'SQL'
SELECT 'container_lines', count(*), md5(coalesce(string_agg(concat_ws('|',
  id, container_id, line_no, destination_code, destination_type, cartons,
  volume::text, raw_json::text, warnings::text, errors::text,
  created_at::text, updated_at::text), E'\n' ORDER BY id), ''))
  FROM container_lines;
SELECT 'containers', count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY id), '')) FROM containers t;
SELECT 'container_destinations', count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY id), '')) FROM container_destinations t;
SELECT 'pallets', count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY id), '')) FROM pallets t;
SELECT 'pallet_events', count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY id), '')) FROM pallet_events t;
SELECT 'import_files', count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY id), '')) FROM import_files t;
SQL
}

mkdir -p "$out_dir"
: >"$summary"
log() { printf '%s\n' "$*" | tee -a "$summary"; }

log "AMZ-POD-03 backfill verification $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# 1. Empty database.
dc exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" "$1"' sh "$empty_db"
api_in "$empty_db" pnpm --filter api prisma migrate deploy >"$runtime_dir/empty-migrate.txt" 2>&1
log "empty-db: migrate deploy OK ($(grep -c "$migration" "$runtime_dir/empty-migrate.txt" || true) mention of $migration)"
test "$(psql_in "$empty_db" -c "SELECT count(*) FROM information_schema.columns WHERE table_name='container_lines' AND column_name IN ('fba_shipment_id','reference_no','weight_kg','shipment_warnings')")" = "4"
test "$(psql_in "$empty_db" -c "SELECT count(*) FROM pg_indexes WHERE indexname='container_lines_fba_shipment_id_idx'")" = "1"
log "empty-db: 4 shipment columns and fba_shipment_id index present"
set +e
api_in "$empty_db" sh -c 'cd /workspace/apps/api && npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script' >"$runtime_dir/empty-drift.sql" 2>/dev/null
api_in "$empty_db" sh -c 'cd /workspace/apps/api && npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code' >/dev/null 2>&1
drift_exit=$?
set -e
drift_statements="$(grep -cE '^(ALTER|CREATE|DROP)' "$runtime_dir/empty-drift.sql" || true)"
drift_shipment="$(grep -cE 'container_lines|fba_shipment_id|reference_no|weight_kg|shipment_warnings' "$runtime_dir/empty-drift.sql" || true)"
log "empty-db: migrate diff --exit-code = $drift_exit; drift statements = $drift_statements; statements touching container_lines/shipment columns = $drift_shipment"
test "$drift_shipment" = "0"
grep -E '^(ALTER|CREATE|DROP)' "$runtime_dir/empty-drift.sql" | sed 's/^/  pre-existing drift: /' | tee -a "$summary"

# 2. Copy of the local database with real history (stays inside postgres).
dc exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" "$1" && pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" >/dev/null' sh "$data_db"
psql_in "$data_db" <<SQL
DROP INDEX IF EXISTS container_lines_fba_shipment_id_idx;
ALTER TABLE container_lines
  DROP COLUMN IF EXISTS fba_shipment_id,
  DROP COLUMN IF EXISTS reference_no,
  DROP COLUMN IF EXISTS weight_kg,
  DROP COLUMN IF EXISTS shipment_warnings;
DELETE FROM _prisma_migrations WHERE migration_name = '$migration';
SQL
pre_snapshot="$(snapshot)"
api_in "$data_db" pnpm --filter api prisma migrate deploy >"$runtime_dir/data-migrate.txt" 2>&1
grep -q "$migration" "$runtime_dir/data-migrate.txt"
post_migrate_snapshot="$(snapshot)"
test "$pre_snapshot" = "$post_migrate_snapshot"
log "data-db: pre-AMZ-POD-03 copy migrated; row counts and non-shipment columns unchanged:"
printf '%s\n' "$post_migrate_snapshot" | awk -F'|' '{print "  " $1 " rows=" $2}' | tee -a "$summary"

cli=(node /workspace/apps/api/dist/src/imports/backfill-shipment-fields.js)
api_in "$data_db" "${cli[@]}" >"$runtime_dir/dry-run.json"
api_in "$data_db" "${cli[@]}" --apply >"$runtime_dir/apply-1.json"
after_first="$(snapshot)"
api_in "$data_db" "${cli[@]}" --apply >"$runtime_dir/apply-2.json"
after_second="$(snapshot)"

for run in dry-run apply-1 apply-2; do
  log "$run: $(jq -c '{mode,containersScanned,containersProcessed,containersSkipped,linesScanned,linesWritten,linesPending,linesUnchanged,linesSkipped,containerSkipReasons,lineSkipReasons}' "$runtime_dir/$run.json")"
done

jq -e '.mode == "dry-run" and .linesWritten == 0' "$runtime_dir/dry-run.json" >/dev/null
jq -e --slurpfile dry "$runtime_dir/dry-run.json" '.mode == "apply" and .linesWritten == $dry[0].linesPending' "$runtime_dir/apply-1.json" >/dev/null
jq -e '.mode == "apply" and .linesWritten == 0 and .linesPending == 0' "$runtime_dir/apply-2.json" >/dev/null
jq -e --slurpfile first "$runtime_dir/apply-1.json" '.linesUnchanged == ($first[0].linesWritten + $first[0].linesUnchanged)' "$runtime_dir/apply-2.json" >/dev/null
test "$pre_snapshot" = "$after_first"
test "$pre_snapshot" = "$after_second"
filled="$(psql_in "$data_db" -c "SELECT count(*) FILTER (WHERE shipment_warnings IS NOT NULL), count(*) FILTER (WHERE fba_shipment_id IS NOT NULL) FROM container_lines")"
log "data-db: lines with shipment columns written / with FBA after backfill = $filled"
log "data-db: non-shipment snapshot identical before migration, after apply 1 and after apply 2"
log "PASS"
