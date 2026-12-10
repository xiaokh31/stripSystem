#!/usr/bin/env bash
# AMZ-POD-04 migration verification on two disposable databases (never the
# live one):
#   1. empty database: every migration applies; the Warehouse List tables
#      exist; drift touching them is reported (must be 0).
#   2. copy of the local database with existing data: rolled back to the
#      pre-AMZ-POD-04 shape, the migration is applied on top of existing rows;
#      every pre-existing table snapshot must be identical and the role grants
#      must be exactly ADMIN/OFFICE manage+read and WAREHOUSE_MANAGER read.
# Output: test-results/amz-pod-04/migration-verification.txt (counts only).

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose_file="$repo_root/infra/docker/compose.local.yml"
run_id="$(date -u +%Y%m%dT%H%M%SZ)$$"
empty_db="amz_pod_04_empty_$(printf '%s' "$run_id" | tr -cd 'A-Za-z0-9' | cut -c1-30)"
data_db="amz_pod_04_data_$(printf '%s' "$run_id" | tr -cd 'A-Za-z0-9' | cut -c1-30)"
migration="20261211090000_fulfillment_center_warehouse_list"
out_dir="$repo_root/test-results/amz-pod-04"
summary="$out_dir/migration-verification.txt"
runtime_dir="$(mktemp -d "${TMPDIR:-/tmp}/amz-pod-04.XXXXXX")"

case "$empty_db:$data_db" in
  amz_pod_04_empty_*:amz_pod_04_data_*) ;;
  *) echo "AMZ-POD-04 verifier target validation failed." >&2; exit 1 ;;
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

grants() {
  psql_in "$1" -c "SELECT string_agg(r.code || ':' || p.code, ',' ORDER BY r.code, p.code)
    FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id WHERE p.code LIKE 'pod.%'"
}

# Every pre-existing public table except the migration ledger, the new
# Warehouse List tables and the pod.* permission rows the migration adds.
snapshot() {
  for table in $(psql_in "$data_db" -c "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name NOT IN ('_prisma_migrations','fulfillment_centers','fulfillment_center_imports','fulfillment_center_audit_events') ORDER BY 1"); do
    case "$table" in
      permissions) filter="WHERE code NOT LIKE 'pod.%'" ;;
      role_permissions) filter="WHERE permission_id NOT IN (SELECT id FROM permissions WHERE code LIKE 'pod.%')" ;;
      *) filter="" ;;
    esac
    psql_in "$data_db" -c "SELECT '$table', count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text), '')) FROM \"$table\" t $filter"
  done
}

expected_grants="ADMIN:pod.warehouse.manage,ADMIN:pod.warehouse.read,OFFICE:pod.warehouse.manage,OFFICE:pod.warehouse.read,WAREHOUSE_MANAGER:pod.warehouse.read"

mkdir -p "$out_dir"
: >"$summary"
log() { printf '%s\n' "$*" | tee -a "$summary"; }

log "AMZ-POD-04 migration verification $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# 1. Empty database.
dc exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" "$1"' sh "$empty_db"
api_in "$empty_db" pnpm --filter api prisma migrate deploy >"$runtime_dir/empty-migrate.txt" 2>&1
grep -q "$migration" "$runtime_dir/empty-migrate.txt"
test "$(psql_in "$empty_db" -c "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('fulfillment_centers','fulfillment_center_imports','fulfillment_center_audit_events')")" = "3"
test "$(psql_in "$empty_db" -c "SELECT count(*) FROM fulfillment_centers")" = "0"
log "empty-db: migrate deploy OK; 3 Warehouse List tables present; 0 Fulfillment Centers seeded"
log "empty-db: pod grants = $(grants "$empty_db")"
set +e
api_in "$empty_db" sh -c 'cd /workspace/apps/api && npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script' >"$runtime_dir/empty-drift.sql" 2>/dev/null
api_in "$empty_db" sh -c 'cd /workspace/apps/api && npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code' >/dev/null 2>&1
drift_exit=$?
set -e
drift_statements="$(grep -cE '^(ALTER|CREATE|DROP)' "$runtime_dir/empty-drift.sql" || true)"
drift_fc="$(grep -ciE 'fulfillment_center|FulfillmentCenter' "$runtime_dir/empty-drift.sql" || true)"
log "empty-db: migrate diff --exit-code = $drift_exit; drift statements = $drift_statements; statements touching Warehouse List objects = $drift_fc"
test "$drift_fc" = "0"
grep -E '^(ALTER|CREATE|DROP)' "$runtime_dir/empty-drift.sql" | sed 's/^/  pre-existing drift: /' | tee -a "$summary" || true

# 2. Copy of the local database with existing data (stays inside postgres).
dc exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" "$1" && pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" >/dev/null' sh "$data_db"
psql_in "$data_db" <<SQL
DROP TABLE IF EXISTS fulfillment_center_audit_events, fulfillment_centers, fulfillment_center_imports;
DROP TYPE IF EXISTS "FulfillmentCenterAuditEventCode", "FulfillmentCenterImportStatus", "FulfillmentCenterSource";
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'pod.%');
DELETE FROM permissions WHERE code LIKE 'pod.%';
DELETE FROM _prisma_migrations WHERE migration_name = '$migration';
SQL
test -z "$(grants "$data_db")"
pre_snapshot="$(snapshot)"
api_in "$data_db" pnpm --filter api prisma migrate deploy >"$runtime_dir/data-migrate.txt" 2>&1
grep -q "$migration" "$runtime_dir/data-migrate.txt"
post_snapshot="$(snapshot)"
test "$pre_snapshot" = "$post_snapshot"
log "data-db: pre-AMZ-POD-04 copy migrated; every existing table unchanged:"
printf '%s\n' "$post_snapshot" | awk -F'|' '$2 > 0 {print "  " $1 " rows=" $2}' | tee -a "$summary"
actual_grants="$(grants "$data_db")"
log "data-db: pod grants = $actual_grants"
test "$actual_grants" = "$expected_grants"
test "$(psql_in "$data_db" -c "SELECT count(*) FROM fulfillment_centers")" = "0"
log "data-db: 0 Fulfillment Centers seeded by the migration"
log "PASS"
