-- AMZ-POD-03: persist the parsed shipment fields (AMZ-POD-01 contract) on
-- every container line. All columns are nullable so existing rows stay valid;
-- historical rows are filled by the audited backfill command, never here.

ALTER TABLE "container_lines"
ADD COLUMN "fba_shipment_id" TEXT,
ADD COLUMN "reference_no" TEXT,
ADD COLUMN "weight_kg" DECIMAL(12,3),
ADD COLUMN "shipment_warnings" JSONB;

CREATE INDEX "container_lines_fba_shipment_id_idx"
ON "container_lines"("fba_shipment_id");
