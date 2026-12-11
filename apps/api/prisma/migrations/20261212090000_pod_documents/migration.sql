-- AMZ-POD-05: Amazon POD (Delivery Order) documents, immutable revisions,
-- revision containers/lines, print events and an append-only audit trail.
-- Purely additive: no existing row is read or changed except the incremental
-- permission grants at the end.
-- CreateEnum
CREATE TYPE "PodDocumentStatus" AS ENUM ('ACTIVE', 'VOIDED');

-- CreateEnum
CREATE TYPE "PodGenerationStatus" AS ENUM ('QUEUED', 'GENERATED', 'FAILED');

-- CreateEnum
CREATE TYPE "PodAuditEventCode" AS ENUM ('CREATED', 'REVISED', 'GENERATED', 'GENERATION_FAILED', 'PDF_DOWNLOADED', 'XLSX_DOWNLOADED', 'PRINT_REQUESTED', 'VOIDED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "GeneratedFileType" ADD VALUE 'POD_DELIVERY_ORDER_PDF';
ALTER TYPE "GeneratedFileType" ADD VALUE 'POD_DELIVERY_ORDER_XLSX';

-- AlterEnum
ALTER TYPE "AsyncJobType" ADD VALUE 'POD_DOCUMENT_GENERATION';

-- CreateTable
CREATE TABLE "pod_documents" (
    "id" TEXT NOT NULL,
    "pod_sequence" INTEGER NOT NULL,
    "pod_number" TEXT NOT NULL,
    "fulfillment_center_id" TEXT NOT NULL,
    "status" "PodDocumentStatus" NOT NULL DEFAULT 'ACTIVE',
    "current_revision_no" INTEGER NOT NULL DEFAULT 0,
    "current_revision_id" TEXT,
    "void_reason" TEXT,
    "voided_by_id" TEXT,
    "voided_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pod_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pod_revisions" (
    "id" TEXT NOT NULL,
    "pod_document_id" TEXT NOT NULL,
    "revision_no" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "fulfillment_center_code" TEXT NOT NULL,
    "fulfillment_center_address" TEXT NOT NULL,
    "isa_id" TEXT NOT NULL,
    "appointment_at" TIMESTAMP(3) NOT NULL,
    "delivery_date_text" TEXT NOT NULL,
    "delivery_date_text_is_default" BOOLEAN NOT NULL,
    "total_pallets" INTEGER NOT NULL,
    "total_cartons" INTEGER NOT NULL,
    "warnings" JSONB NOT NULL,
    "render_payload" JSONB NOT NULL,
    "generation_status" "PodGenerationStatus" NOT NULL DEFAULT 'QUEUED',
    "generation_error_code" TEXT,
    "generation_attempt" INTEGER NOT NULL DEFAULT 0,
    "generated_at" TIMESTAMP(3),
    "pdf_file_id" TEXT,
    "xlsx_file_id" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pod_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pod_revision_containers" (
    "id" TEXT NOT NULL,
    "revision_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "container_id" TEXT NOT NULL,
    "container_no" TEXT NOT NULL,
    "system_pallets" INTEGER NOT NULL,
    "used_pallets" INTEGER NOT NULL,
    "default_pallets" INTEGER NOT NULL,
    "pallet_override" INTEGER,
    "pallet_count" INTEGER NOT NULL,

    CONSTRAINT "pod_revision_containers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pod_revision_lines" (
    "id" TEXT NOT NULL,
    "revision_id" TEXT NOT NULL,
    "revision_container_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "container_line_id" TEXT NOT NULL,
    "source_line_no" INTEGER NOT NULL,
    "source_fba_shipment_id" TEXT,
    "source_reference_no" TEXT,
    "source_cartons" INTEGER,
    "source_weight_kg" DECIMAL(12,3),
    "override_fba_shipment_id" TEXT,
    "override_reference_no" TEXT,
    "override_cartons" INTEGER,
    "override_weight_kg" DECIMAL(12,3),
    "fba_shipment_id" TEXT NOT NULL,
    "reference_no" TEXT,
    "cartons" INTEGER NOT NULL,
    "weight_kg" DECIMAL(12,3),
    "warnings" JSONB NOT NULL,

    CONSTRAINT "pod_revision_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pod_print_events" (
    "id" TEXT NOT NULL,
    "pod_document_id" TEXT NOT NULL,
    "revision_id" TEXT NOT NULL,
    "revision_no" INTEGER NOT NULL,
    "actor_user_id" TEXT,
    "actor_display_snapshot" TEXT NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pod_print_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pod_audit_events" (
    "id" TEXT NOT NULL,
    "pod_document_id" TEXT NOT NULL,
    "event_code" "PodAuditEventCode" NOT NULL,
    "revision_no" INTEGER,
    "details" JSONB,
    "actor_user_id" TEXT,
    "actor_display_snapshot" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pod_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pod_documents_pod_sequence_key" ON "pod_documents"("pod_sequence");

-- CreateIndex
CREATE UNIQUE INDEX "pod_documents_pod_number_key" ON "pod_documents"("pod_number");

-- CreateIndex
CREATE UNIQUE INDEX "pod_documents_current_revision_id_key" ON "pod_documents"("current_revision_id");

-- CreateIndex
CREATE INDEX "pod_documents_status_created_at_idx" ON "pod_documents"("status", "created_at");

-- CreateIndex
CREATE INDEX "pod_documents_fulfillment_center_id_idx" ON "pod_documents"("fulfillment_center_id");

-- CreateIndex
CREATE INDEX "pod_documents_created_at_idx" ON "pod_documents"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revisions_idempotency_key_key" ON "pod_revisions"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revisions_pdf_file_id_key" ON "pod_revisions"("pdf_file_id");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revisions_xlsx_file_id_key" ON "pod_revisions"("xlsx_file_id");

-- CreateIndex
CREATE INDEX "pod_revisions_isa_id_idx" ON "pod_revisions"("isa_id");

-- CreateIndex
CREATE INDEX "pod_revisions_appointment_at_idx" ON "pod_revisions"("appointment_at");

-- CreateIndex
CREATE INDEX "pod_revisions_generation_status_idx" ON "pod_revisions"("generation_status");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revisions_pod_document_id_revision_no_key" ON "pod_revisions"("pod_document_id", "revision_no");

-- CreateIndex
CREATE INDEX "pod_revision_containers_container_id_idx" ON "pod_revision_containers"("container_id");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revision_containers_revision_id_container_id_key" ON "pod_revision_containers"("revision_id", "container_id");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revision_containers_revision_id_position_key" ON "pod_revision_containers"("revision_id", "position");

-- CreateIndex
CREATE INDEX "pod_revision_lines_fba_shipment_id_idx" ON "pod_revision_lines"("fba_shipment_id");

-- CreateIndex
CREATE INDEX "pod_revision_lines_container_line_id_idx" ON "pod_revision_lines"("container_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revision_lines_revision_id_container_line_id_key" ON "pod_revision_lines"("revision_id", "container_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "pod_revision_lines_revision_container_id_position_key" ON "pod_revision_lines"("revision_container_id", "position");

-- CreateIndex
CREATE INDEX "pod_print_events_pod_document_id_requested_at_idx" ON "pod_print_events"("pod_document_id", "requested_at");

-- CreateIndex
CREATE INDEX "pod_print_events_revision_id_idx" ON "pod_print_events"("revision_id");

-- CreateIndex
CREATE INDEX "pod_print_events_actor_user_id_idx" ON "pod_print_events"("actor_user_id");

-- CreateIndex
CREATE INDEX "pod_audit_events_pod_document_id_occurred_at_idx" ON "pod_audit_events"("pod_document_id", "occurred_at");

-- CreateIndex
CREATE INDEX "pod_audit_events_actor_user_id_occurred_at_idx" ON "pod_audit_events"("actor_user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "pod_audit_events_event_code_idx" ON "pod_audit_events"("event_code");

-- AddForeignKey
ALTER TABLE "pod_documents" ADD CONSTRAINT "pod_documents_fulfillment_center_id_fkey" FOREIGN KEY ("fulfillment_center_id") REFERENCES "fulfillment_centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_documents" ADD CONSTRAINT "pod_documents_current_revision_id_fkey" FOREIGN KEY ("current_revision_id") REFERENCES "pod_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_documents" ADD CONSTRAINT "pod_documents_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_documents" ADD CONSTRAINT "pod_documents_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revisions" ADD CONSTRAINT "pod_revisions_pod_document_id_fkey" FOREIGN KEY ("pod_document_id") REFERENCES "pod_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revisions" ADD CONSTRAINT "pod_revisions_pdf_file_id_fkey" FOREIGN KEY ("pdf_file_id") REFERENCES "generated_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revisions" ADD CONSTRAINT "pod_revisions_xlsx_file_id_fkey" FOREIGN KEY ("xlsx_file_id") REFERENCES "generated_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revisions" ADD CONSTRAINT "pod_revisions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revision_containers" ADD CONSTRAINT "pod_revision_containers_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "pod_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revision_containers" ADD CONSTRAINT "pod_revision_containers_container_id_fkey" FOREIGN KEY ("container_id") REFERENCES "containers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revision_lines" ADD CONSTRAINT "pod_revision_lines_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "pod_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revision_lines" ADD CONSTRAINT "pod_revision_lines_revision_container_id_fkey" FOREIGN KEY ("revision_container_id") REFERENCES "pod_revision_containers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_revision_lines" ADD CONSTRAINT "pod_revision_lines_container_line_id_fkey" FOREIGN KEY ("container_line_id") REFERENCES "container_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_print_events" ADD CONSTRAINT "pod_print_events_pod_document_id_fkey" FOREIGN KEY ("pod_document_id") REFERENCES "pod_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_print_events" ADD CONSTRAINT "pod_print_events_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "pod_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_print_events" ADD CONSTRAINT "pod_print_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_audit_events" ADD CONSTRAINT "pod_audit_events_pod_document_id_fkey" FOREIGN KEY ("pod_document_id") REFERENCES "pod_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_audit_events" ADD CONSTRAINT "pod_audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Permissions (incremental, same as apps/api/src/auth/default-rbac.ts).
WITH permission_rows(id, code, description) AS (
  VALUES
    ('permission_pod_document_read', 'pod.document.read', 'Read, search and download POD documents.'),
    ('permission_pod_document_create', 'pod.document.create', 'Create POD documents from unloaded containers.'),
    ('permission_pod_document_update', 'pod.document.update', 'Save new POD revisions and regenerate POD files.'),
    ('permission_pod_document_print', 'pod.document.print', 'Request printing of a POD revision PDF.'),
    ('permission_pod_document_void', 'pod.document.void', 'Void a POD document with a reason.')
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
    ('ADMIN', 'pod.document.read'),
    ('ADMIN', 'pod.document.create'),
    ('ADMIN', 'pod.document.update'),
    ('ADMIN', 'pod.document.print'),
    ('ADMIN', 'pod.document.void'),
    ('OFFICE', 'pod.document.read'),
    ('OFFICE', 'pod.document.create'),
    ('OFFICE', 'pod.document.update'),
    ('OFFICE', 'pod.document.print'),
    ('OFFICE', 'pod.document.void'),
    ('WAREHOUSE_MANAGER', 'pod.document.read'),
    ('WAREHOUSE_MANAGER', 'pod.document.print')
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
