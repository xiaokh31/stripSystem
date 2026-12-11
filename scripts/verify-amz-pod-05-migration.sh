#!/usr/bin/env bash
# AMZ-POD-05 migration verification on two disposable databases (never the
# live one):
#   1. empty database: every migration applies; the five POD tables exist;
#      drift touching POD objects is reported (must be 0).
#   2. copy of the local database with existing data: rolled back to the
#      pre-AMZ-POD-05 shape (POD tables, enums and the three added enum values
#      removed), the migration is applied on top of existing rows; every
#      pre-existing table snapshot must be identical and the pod.document.*
#      grants must match the product role matrix exactly.
# Output: test-results/amz-pod-05/migration-verification.txt (counts only).

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose_file="$repo_root/infra/docker/compose.local.yml"
run_id="$(date -u +%Y%m%dT%H%M%SZ)$$"
empty_db="amz_pod_05_empty_$(printf '%s' "$run_id" | tr -cd 'A-Za-z0-9' | cut -c1-30)"
data_db="amz_pod_05_data_$(printf '%s' "$run_id" | tr -cd 'A-Za-z0-9' | cut -c1-30)"
migration="20261212090000_pod_documents"
out_dir="$repo_root/test-results/amz-pod-05"
summary="$out_dir/migration-verification.txt"
runtime_dir="$(mktemp -d "${TMPDIR:-/tmp}/amz-pod-05.XXXXXX")"

case "$empty_db:$data_db" in
  amz_pod_05_empty_*:amz_pod_05_data_*) ;;
  *) echo "AMZ-POD-05 verifier target validation failed." >&2; exit 1 ;;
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
  psql_in "$1" -c "SELECT coalesce(string_agg(r.code || ':' || p.code, ',' ORDER BY r.code, p.code), '')
    FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id WHERE p.code LIKE 'pod.document.%'"
}

pod_tables="'pod_documents','pod_revisions','pod_revision_containers','pod_revision_lines','pod_print_events','pod_audit_events'"

# Every pre-existing public table except the migration ledger, the new POD
# tables and the pod.document.* permission rows the migration adds.
snapshot() {
  for table in $(psql_in "$data_db" -c "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name NOT IN ('_prisma_migrations',$pod_tables) ORDER BY 1"); do
    case "$table" in
      permissions) filter="WHERE code NOT LIKE 'pod.document.%'" ;;
      role_permissions) filter="WHERE permission_id NOT IN (SELECT id FROM permissions WHERE code LIKE 'pod.document.%')" ;;
      *) filter="" ;;
    esac
    psql_in "$data_db" -c "SELECT '$table', count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text), '')) FROM \"$table\" t $filter"
  done
}

expected_grants="ADMIN:pod.document.create,ADMIN:pod.document.print,ADMIN:pod.document.read,ADMIN:pod.document.update,ADMIN:pod.document.void,OFFICE:pod.document.create,OFFICE:pod.document.print,OFFICE:pod.document.read,OFFICE:pod.document.update,OFFICE:pod.document.void,WAREHOUSE_MANAGER:pod.document.print,WAREHOUSE_MANAGER:pod.document.read"

mkdir -p "$out_dir"
: >"$summary"
log() { printf '%s\n' "$*" | tee -a "$summary"; }

log "AMZ-POD-05 migration verification $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# 1. Empty database.
dc exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" "$1"' sh "$empty_db"
api_in "$empty_db" pnpm --filter api prisma migrate deploy >"$runtime_dir/empty-migrate.txt" 2>&1
grep -q "$migration" "$runtime_dir/empty-migrate.txt"
test "$(psql_in "$empty_db" -c "SELECT count(*) FROM information_schema.tables WHERE table_name IN ($pod_tables)")" = "6"
log "empty-db: migrate deploy OK; 6 POD tables present"
log "empty-db: pod.document grants = $(grants "$empty_db")"
set +e
api_in "$empty_db" sh -c 'cd /workspace/apps/api && npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script' >"$runtime_dir/empty-drift.sql" 2>/dev/null
api_in "$empty_db" sh -c 'cd /workspace/apps/api && npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code' >/dev/null 2>&1
drift_exit=$?
set -e
drift_statements="$(grep -cE '^(ALTER|CREATE|DROP)' "$runtime_dir/empty-drift.sql" || true)"
drift_pod="$(grep -ciE 'pod_(documents|revision|print|audit)|"Pod|POD_DELIVERY|POD_DOCUMENT' "$runtime_dir/empty-drift.sql" || true)"
log "empty-db: migrate diff --exit-code = $drift_exit; drift statements = $drift_statements; statements touching POD objects = $drift_pod"
test "$drift_pod" = "0"
grep -E '^(ALTER|CREATE|DROP)' "$runtime_dir/empty-drift.sql" | sed 's/^/  pre-existing drift: /' | tee -a "$summary" || true

# 2. Copy of the local database with existing data (stays inside postgres).
dc exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" "$1" && pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" >/dev/null' sh "$data_db"
psql_in "$data_db" <<'SQL'
DROP TABLE IF EXISTS pod_print_events, pod_audit_events, pod_revision_lines, pod_revision_containers CASCADE;
ALTER TABLE IF EXISTS pod_documents DROP CONSTRAINT IF EXISTS pod_documents_current_revision_id_fkey;
DROP TABLE IF EXISTS pod_revisions, pod_documents CASCADE;
DROP TYPE IF EXISTS "PodAuditEventCode", "PodGenerationStatus", "PodDocumentStatus";
-- PostgreSQL cannot drop an enum value: rebuild the two enums without the
-- three values the migration adds, retyping every column that uses them.
DO $$
DECLARE
  enum_name text;
  labels text;
  col record;
  idx record;
  saved_indexes text[];
BEGIN
  FOREACH enum_name IN ARRAY ARRAY['GeneratedFileType', 'AsyncJobType'] LOOP
    -- Indexes whose definition mentions the enum (partial predicates) are
    -- dropped and recreated verbatim around the retype.
    saved_indexes := ARRAY[]::text[];
    FOR idx IN
      SELECT i.schemaname, i.indexname, i.indexdef FROM pg_indexes i
       WHERE i.schemaname = 'public' AND i.indexdef LIKE '%"' || enum_name || '"%'
    LOOP
      saved_indexes := saved_indexes || idx.indexdef;
      EXECUTE format('DROP INDEX %I.%I', idx.schemaname, idx.indexname);
    END LOOP;
    SELECT string_agg(quote_literal(e.enumlabel), ',' ORDER BY e.enumsortorder) INTO labels
      FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
     WHERE t.typname = enum_name
       AND e.enumlabel NOT IN ('POD_DELIVERY_ORDER_PDF', 'POD_DELIVERY_ORDER_XLSX', 'POD_DOCUMENT_GENERATION');
    EXECUTE format('ALTER TYPE %I RENAME TO %I', enum_name, enum_name || '_pre05');
    EXECUTE format('CREATE TYPE %I AS ENUM (%s)', enum_name, labels);
    FOR col IN
      SELECT c.table_name, c.column_name FROM information_schema.columns c
       WHERE c.table_schema = 'public' AND c.udt_name = enum_name || '_pre05'
    LOOP
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE %I USING %I::text::%I',
        col.table_name, col.column_name, enum_name, col.column_name, enum_name);
    END LOOP;
    EXECUTE format('DROP TYPE %I', enum_name || '_pre05');
    FOR i IN 1 .. coalesce(array_length(saved_indexes, 1), 0) LOOP
      EXECUTE saved_indexes[i];
    END LOOP;
  END LOOP;
END $$;
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE 'pod.document.%');
DELETE FROM permissions WHERE code LIKE 'pod.document.%';
SQL
psql_in "$data_db" -c "DELETE FROM _prisma_migrations WHERE migration_name = '$migration'"
test -z "$(grants "$data_db")"
test "$(psql_in "$data_db" -c "SELECT count(*) FROM pg_enum WHERE enumlabel IN ('POD_DELIVERY_ORDER_PDF','POD_DELIVERY_ORDER_XLSX','POD_DOCUMENT_GENERATION')")" = "0"
pre_snapshot="$(snapshot)"
api_in "$data_db" pnpm --filter api prisma migrate deploy >"$runtime_dir/data-migrate.txt" 2>&1
grep -q "$migration" "$runtime_dir/data-migrate.txt"
post_snapshot="$(snapshot)"
test "$pre_snapshot" = "$post_snapshot"
log "data-db: pre-AMZ-POD-05 copy migrated; every existing table unchanged:"
printf '%s\n' "$post_snapshot" | awk -F'|' '$2 > 0 {print "  " $1 " rows=" $2}' | tee -a "$summary"
actual_grants="$(grants "$data_db")"
log "data-db: pod.document grants = $actual_grants"
test "$actual_grants" = "$expected_grants"
test "$(psql_in "$data_db" -c "SELECT count(*) FROM pod_documents")" = "0"
log "data-db: 0 POD documents created by the migration"
log "PASS"
