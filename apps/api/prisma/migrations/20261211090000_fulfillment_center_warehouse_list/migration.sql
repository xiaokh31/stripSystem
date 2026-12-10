-- AMZ-POD-04: Fulfillment Center Warehouse List, its one-time audited
-- upload-preview-confirm import, and an append-only audit trail.
-- No Warehouse List rows are seeded here: they arrive through the import.
-- CreateEnum
CREATE TYPE "FulfillmentCenterSource" AS ENUM ('MANUAL', 'IMPORT');

-- CreateEnum
CREATE TYPE "FulfillmentCenterImportStatus" AS ENUM ('PREVIEWED', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "FulfillmentCenterAuditEventCode" AS ENUM ('CREATED', 'UPDATED', 'DEACTIVATED', 'ACTIVATED', 'DELETED', 'IMPORT_CONFIRMED');

-- CreateTable
CREATE TABLE "fulfillment_centers" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "postal_code" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "source" "FulfillmentCenterSource" NOT NULL DEFAULT 'MANUAL',
    "import_id" TEXT,
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fulfillment_centers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_center_imports" (
    "id" TEXT NOT NULL,
    "original_filename" TEXT NOT NULL,
    "stored_path" TEXT NOT NULL,
    "file_sha256" TEXT NOT NULL,
    "file_size_bytes" BIGINT NOT NULL,
    "status" "FulfillmentCenterImportStatus" NOT NULL DEFAULT 'PREVIEWED',
    "source_rows" JSONB NOT NULL,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "new_count" INTEGER NOT NULL DEFAULT 0,
    "same_count" INTEGER NOT NULL DEFAULT 0,
    "conflict_count" INTEGER NOT NULL DEFAULT 0,
    "invalid_count" INTEGER NOT NULL DEFAULT 0,
    "created_count" INTEGER NOT NULL DEFAULT 0,
    "uploaded_by_id" TEXT,
    "confirmed_by_id" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fulfillment_center_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_center_audit_events" (
    "id" TEXT NOT NULL,
    "event_code" "FulfillmentCenterAuditEventCode" NOT NULL,
    "fulfillment_center_id" TEXT,
    "code_snapshot" TEXT,
    "import_id" TEXT,
    "before" JSONB,
    "after" JSONB,
    "actor_user_id" TEXT,
    "actor_display_snapshot" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fulfillment_center_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_centers_code_key" ON "fulfillment_centers"("code");

-- CreateIndex
CREATE INDEX "fulfillment_centers_active_code_idx" ON "fulfillment_centers"("active", "code");

-- CreateIndex
CREATE INDEX "fulfillment_centers_import_id_idx" ON "fulfillment_centers"("import_id");

-- CreateIndex
CREATE INDEX "fulfillment_center_imports_file_sha256_status_idx" ON "fulfillment_center_imports"("file_sha256", "status");

-- CreateIndex
CREATE INDEX "fulfillment_center_imports_created_at_idx" ON "fulfillment_center_imports"("created_at");

-- CreateIndex
CREATE INDEX "fulfillment_center_audit_events_fulfillment_center_id_occur_idx" ON "fulfillment_center_audit_events"("fulfillment_center_id", "occurred_at");

-- CreateIndex
CREATE INDEX "fulfillment_center_audit_events_import_id_idx" ON "fulfillment_center_audit_events"("import_id");

-- CreateIndex
CREATE INDEX "fulfillment_center_audit_events_actor_user_id_occurred_at_idx" ON "fulfillment_center_audit_events"("actor_user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "fulfillment_center_audit_events_occurred_at_idx" ON "fulfillment_center_audit_events"("occurred_at");

-- AddForeignKey
ALTER TABLE "fulfillment_centers" ADD CONSTRAINT "fulfillment_centers_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "fulfillment_center_imports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_centers" ADD CONSTRAINT "fulfillment_centers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_centers" ADD CONSTRAINT "fulfillment_centers_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_center_imports" ADD CONSTRAINT "fulfillment_center_imports_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_center_imports" ADD CONSTRAINT "fulfillment_center_imports_confirmed_by_id_fkey" FOREIGN KEY ("confirmed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_center_audit_events" ADD CONSTRAINT "fulfillment_center_audit_events_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "fulfillment_center_imports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_center_audit_events" ADD CONSTRAINT "fulfillment_center_audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Permissions (incremental, same as apps/api/src/auth/default-rbac.ts).
WITH permission_rows(id, code, description) AS (
  VALUES
    ('permission_pod_warehouse_read', 'pod.warehouse.read', 'Read the POD Fulfillment Center Warehouse List.'),
    ('permission_pod_warehouse_manage', 'pod.warehouse.manage', 'Create, edit, deactivate, delete and import Fulfillment Centers.')
)
INSERT INTO "permissions" ("id", "code", "category", "description", "is_system", "created_at", "updated_at")
SELECT id, code, 'pod', description, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM permission_rows
ON CONFLICT ("code") DO UPDATE SET
  "category" = EXCLUDED."category",
  "description" = EXCLUDED."description",
  "is_system" = true,
  "updated_at" = CURRENT_TIMESTAMP;

WITH role_permission_codes(role_code, permission_code) AS (
  VALUES
    ('ADMIN', 'pod.warehouse.read'),
    ('ADMIN', 'pod.warehouse.manage'),
    ('OFFICE', 'pod.warehouse.read'),
    ('OFFICE', 'pod.warehouse.manage'),
    ('WAREHOUSE_MANAGER', 'pod.warehouse.read')
)
INSERT INTO "role_permissions" ("id", "role_id", "permission_id", "created_at", "updated_at")
SELECT
  'rp_' || md5(role_permission_codes.role_code || ':' || role_permission_codes.permission_code),
  roles."id",
  permissions."id",
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM role_permission_codes
JOIN "roles" roles ON roles."code" = role_permission_codes.role_code
JOIN "permissions" permissions ON permissions."code" = role_permission_codes.permission_code
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
