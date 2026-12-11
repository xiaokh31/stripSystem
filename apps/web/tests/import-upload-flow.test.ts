import test from "node:test";
import assert from "node:assert/strict";
import {
  buildUploadQueue,
  clampProgressPercent,
  classifyUploadFailure,
  formatFileSize,
  isAllowedImportFile,
  isWithinImportUploadLimit,
  MAX_IMPORT_UPLOAD_BYTES,
} from "../src/components/imports/import-upload-flow";

test("upload flow accepts .xlsx and legacy .xls files only (FILE-UPLOAD-02)", () => {
  assert.equal(isAllowedImportFile({ name: "Unloading Plan.xlsx" }), true);
  assert.equal(isAllowedImportFile({ name: "BESTAR.XLSX" }), true);
  assert.equal(isAllowedImportFile({ name: "ECMU6316061B.xls" }), true);
  assert.equal(isAllowedImportFile({ name: "LEGACY.XLS" }), true);
  assert.equal(isAllowedImportFile({ name: "notes.xlsm" }), false);
  assert.equal(isAllowedImportFile({ name: "notes.xlsb" }), false);
  assert.equal(isAllowedImportFile({ name: "notes.csv" }), false);
});

test("upload queue marks invalid files without treating them as uploaded", () => {
  const queue = buildUploadQueue([
    { name: "plan-a.xlsx", size: 2048 },
    { name: "readme.txt", size: 10 },
  ]);

  assert.equal(queue.length, 2);
  assert.equal(queue[0]?.status, "queued");
  assert.equal(queue[0]?.progressPercent, 0);
  assert.equal(queue[1]?.status, "invalid");
  assert.equal(queue[1]?.errorCode, "INVALID_FILE_TYPE");
});

test("upload queue rejects files above the application limit before network upload", () => {
  assert.equal(
    isWithinImportUploadLimit({
      name: "within-limit.xlsx",
      size: MAX_IMPORT_UPLOAD_BYTES,
    }),
    true,
  );
  assert.equal(
    isWithinImportUploadLimit({
      name: "over-limit.xlsx",
      size: MAX_IMPORT_UPLOAD_BYTES + 1,
    }),
    false,
  );

  const [item] = buildUploadQueue([
    { name: "over-limit.xlsx", size: MAX_IMPORT_UPLOAD_BYTES + 1 },
  ]);
  assert.equal(item?.status, "invalid");
  assert.equal(item?.errorCode, "UPLOAD_FILE_TOO_LARGE");
});

test("duplicate import errors expose existing import details", () => {
  const failure = classifyUploadFailure({
    code: "DUPLICATE_IMPORT",
    message: "A file with this SHA-256 already exists.",
    details: {
      existingImport: {
        id: "import-1",
        originalFilename: "Unloading Plan CSNU8877228.xlsx",
        fileSha256: "sha256",
        importStatus: "UPLOADED",
        parseStatus: "NOT_PARSED",
      },
    },
  });

  assert.equal(failure.status, "duplicate");
  assert.equal(failure.errorCode, "DUPLICATE_IMPORT");
  assert.equal(failure.existingImport?.id, "import-1");
});

test("progress and file size formatting stay stable for upload rows", () => {
  assert.equal(clampProgressPercent(-1), 0);
  assert.equal(clampProgressPercent(23.6), 24);
  assert.equal(clampProgressPercent(101), 100);
  assert.equal(formatFileSize(0), "0 B");
  assert.equal(formatFileSize(1536), "1.5 KB");
});
