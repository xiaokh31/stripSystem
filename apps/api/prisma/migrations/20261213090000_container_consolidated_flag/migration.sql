-- FILE-UPLOAD-03: consolidated-container marker. Purely additive; every existing
-- container stays not consolidated until the documented dry-run backfill is run.
-- AlterTable
ALTER TABLE "containers" ADD COLUMN     "consolidated_source" TEXT,
ADD COLUMN     "is_consolidated" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "containers_is_consolidated_idx" ON "containers"("is_consolidated");
