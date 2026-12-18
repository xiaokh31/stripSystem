import { spawnSync } from "node:child_process";
import { readFile, rm, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";

/**
 * Shared PostgreSQL/storage access for E2E fixtures.
 *
 * - `insertImportFilesSql` is the only place in `apps/web/e2e` that writes an
 *   `INSERT INTO import_files`; a new NOT NULL column is added here once.
 * - API responses never expose server paths, so specs that need a stored file
 *   look the path up here by the IDs they created themselves.
 */

const STORAGE_ROOT = "/workspace/storage/";

export function runSql(
  input: string,
  variables: Record<string, string> = {},
): string {
  const result = spawnSync(
    "psql",
    [
      "-X",
      "-q",
      "-At",
      "-h",
      requiredEnv("POSTGRES_HOST"),
      "-U",
      requiredEnv("POSTGRES_USER"),
      "-d",
      requiredEnv("POSTGRES_DB"),
      "-v",
      "ON_ERROR_STOP=1",
      ...Object.entries(variables).flatMap(([name, value]) => [
        "-v",
        `${name}=${value}`,
      ]),
    ],
    {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: requiredEnv("POSTGRES_PASSWORD") },
      input,
    },
  );
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

export function sqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function sqlJson(value: unknown): string {
  return `${sqlText(JSON.stringify(value))}::jsonb`;
}

interface StoredFileFixture {
  /** Minutes after NOW(); negative values are in the past. */
  createdOffsetMinutes?: number;
  deleted?: boolean;
  fileSha256: string;
  id: string;
  originalFilename: string;
  parseStatus: string;
  storedPath: string;
}

export interface ImportFileFixture extends StoredFileFixture {
  errorCount?: number;
  fileSizeBytes?: number;
  format?: string;
  importedById?: string;
  importStatus?: string;
  mimeType?: string;
  parserVersion?: string;
  rawMetadata?: unknown;
  warningCount?: number;
}

/** Returns one INSERT statement so callers can keep it in their transaction. */
export function insertImportFilesSql(rows: ImportFileFixture[]): string {
  const values = rows.map((row) => {
    const at = timestampSql(row);
    return `(${[
      sqlText(row.id),
      sqlText(row.originalFilename),
      sqlText(path.posix.basename(row.storedPath)),
      sqlText(row.storedPath),
      sqlText(row.fileSha256),
      optionalText(row.mimeType),
      row.fileSizeBytes ?? "NULL",
      sqlText(row.format ?? "UNKNOWN"),
      sqlText(row.importStatus ?? "UPLOADED"),
      sqlText(row.parseStatus),
      optionalText(row.parserVersion),
      row.warningCount ?? 0,
      row.errorCount ?? 0,
      row.rawMetadata === undefined ? "NULL" : sqlJson(row.rawMetadata),
      optionalText(row.importedById),
      row.deleted ? "NOW()" : "NULL",
      at,
      at,
    ].join(", ")})`;
  });
  return insertSql(
    "import_files",
    `id, original_filename, storage_basename, stored_path, file_sha256, mime_type,
  file_size_bytes, format, import_status, parse_status, parser_version,
  warning_count, error_count, raw_metadata, imported_by_id, deleted_at,
  created_at, updated_at`,
    values,
  );
}

/** `attendance_imports` has the same storage columns as `import_files`. */
export function insertAttendanceImportsSql(rows: StoredFileFixture[]): string {
  const values = rows.map((row) => {
    const at = timestampSql(row);
    return `(${[
      sqlText(row.id),
      sqlText(row.originalFilename),
      sqlText(path.posix.basename(row.storedPath)),
      sqlText(row.storedPath),
      sqlText(row.fileSha256),
      sqlText("UPLOADED"),
      sqlText(row.parseStatus),
      row.deleted ? "NOW()" : "NULL",
      at,
      at,
    ].join(", ")})`;
  });
  return insertSql(
    "attendance_imports",
    `id, original_filename, storage_basename, stored_path, file_sha256,
  import_status, parse_status, deleted_at, created_at, updated_at`,
    values,
  );
}

export function importStoragePath(importId: string): string {
  return singleStoragePath(
    runSql("SELECT stored_path FROM import_files WHERE id = :'id';", {
      id: importId,
    }),
  );
}

export function attendanceStoragePath(attendanceImportId: string): string {
  return singleStoragePath(
    runSql("SELECT stored_path FROM attendance_imports WHERE id = :'id';", {
      id: attendanceImportId,
    }),
  );
}

export function generatedFileStoragePath(generatedFileId: string): string {
  return singleStoragePath(
    runSql("SELECT storage_path FROM generated_files WHERE id = :'id';", {
      id: generatedFileId,
    }),
  );
}

/**
 * Deletes the named containers, everything the API derived from them, their
 * source imports and the stored files. Every key must belong to the calling
 * test; unknown keys are ignored so it is safe after a partial setup.
 *
 * `importIds` also removes imports the test already deleted through the API:
 * `DELETE /api/imports/:id` keeps the row as a tombstone (and an audit row in
 * `correction_feedback`), which is product behaviour, not test cleanup.
 */
export async function cleanupContainerFixtures(input: {
  containerNos: string[];
  importFilenames?: string[];
  importIds?: string[];
}): Promise<void> {
  const variables = {
    container_nos: listVariable(input.containerNos),
    import_filenames: listVariable(input.importFilenames ?? []),
    import_ids: listVariable(input.importIds ?? []),
  };
  const ownedContainerNos = lines(
    runSql(
      `BEGIN;
${TARGET_CONTAINERS_SQL}
SELECT container_no FROM containers WHERE id IN (SELECT id FROM target_containers);
COMMIT;`,
      variables,
    ),
  );
  const storagePaths = lines(
    runSql(
      `BEGIN;
${TARGET_CONTAINERS_SQL}
SELECT stored_path FROM import_files WHERE id IN (SELECT id FROM target_imports)
UNION
SELECT storage_path FROM generated_files
 WHERE (container_id IN (SELECT id FROM target_containers)
     OR import_file_id IN (SELECT id FROM target_imports))
   AND storage_path IS NOT NULL;
COMMIT;`,
      variables,
    ),
  );
  runSql(
    `BEGIN;
${TARGET_CONTAINERS_SQL}
CREATE TEMP TABLE target_destinations ON COMMIT DROP AS
  SELECT id FROM container_destinations
   WHERE container_id IN (SELECT id FROM target_containers);
CREATE TEMP TABLE target_pallets ON COMMIT DROP AS
  SELECT id FROM pallets
   WHERE container_destination_id IN (SELECT id FROM target_destinations);
CREATE TEMP TABLE target_adjustments ON COMMIT DROP AS
  SELECT id FROM inventory_adjustments
   WHERE container_id IN (SELECT id FROM target_containers);
-- A load job planned by container number has its containers only on its lines;
-- take it only when every line belongs to this test.
CREATE TEMP TABLE target_load_jobs ON COMMIT DROP AS
  SELECT id FROM load_jobs WHERE container_id IN (SELECT id FROM target_containers)
  UNION
  SELECT load_job_id FROM load_job_lines
   GROUP BY load_job_id
  HAVING bool_and(COALESCE(container_id IN (SELECT id FROM target_containers), false));
CREATE TEMP TABLE target_pay ON COMMIT DROP AS
  SELECT pay_container_id AS id FROM pay_container_containers
   WHERE container_id IN (SELECT id FROM target_containers);
CREATE TEMP TABLE target_files ON COMMIT DROP AS
  SELECT id FROM generated_files
   WHERE container_id IN (SELECT id FROM target_containers)
      OR import_file_id IN (SELECT id FROM target_imports);

DELETE FROM correction_feedback
 WHERE container_id IN (SELECT id FROM target_containers)
    OR container_destination_id IN (SELECT id FROM target_destinations)
    OR pallet_id IN (SELECT id FROM target_pallets)
    OR pay_container_id IN (SELECT id FROM target_pay)
    OR import_file_id IN (SELECT id FROM target_imports)
    OR generated_file_id IN (SELECT id FROM target_files);
DELETE FROM pallet_events
 WHERE pallet_id IN (SELECT id FROM target_pallets)
    OR load_job_id IN (SELECT id FROM target_load_jobs)
    OR inventory_adjustment_id IN (SELECT id FROM target_adjustments);
DELETE FROM inventory_adjustments WHERE id IN (SELECT id FROM target_adjustments);
DELETE FROM async_jobs
 WHERE container_id IN (SELECT id FROM target_containers)
    OR import_file_id IN (SELECT id FROM target_imports)
    OR generated_file_id IN (SELECT id FROM target_files);
DELETE FROM parser_profile_audit_events
 WHERE import_file_id IN (SELECT id FROM target_imports)
    OR container_id IN (SELECT id FROM target_containers);
DELETE FROM generated_files WHERE id IN (SELECT id FROM target_files);
DELETE FROM pallets WHERE id IN (SELECT id FROM target_pallets);
DELETE FROM load_jobs WHERE id IN (SELECT id FROM target_load_jobs);
DELETE FROM pay_containers WHERE id IN (SELECT id FROM target_pay);
DELETE FROM container_lines WHERE container_id IN (SELECT id FROM target_containers);
DELETE FROM container_destinations WHERE id IN (SELECT id FROM target_destinations);
DELETE FROM containers WHERE id IN (SELECT id FROM target_containers);
DELETE FROM import_files WHERE id IN (SELECT id FROM target_imports);
COMMIT;`,
    variables,
  );
  await removeStoredFiles(storagePaths);
  for (const containerNo of ownedContainerNos) {
    await removeOwnedDirectory("labels", containerNo);
    await removeOwnedDirectory("reports", containerNo);
  }
}

/** Deletes attendance imports by the SHA-256 of the files this run derived. */
export async function cleanupAttendanceImports(
  fileSha256s: string[],
): Promise<void> {
  const variables = { shas: listVariable(fileSha256s) };
  const targets = `SELECT id FROM attendance_imports
   WHERE file_sha256 = ANY(string_to_array(:'shas', ','))`;
  const attendanceImportIds = lines(runSql(`${targets};`, variables));
  const storagePaths = lines(
    runSql(
      `SELECT stored_path FROM attendance_imports WHERE id IN (${targets})
UNION
SELECT storage_path FROM wage_generated_files
 WHERE attendance_import_id IN (${targets}) AND storage_path IS NOT NULL;`,
      variables,
    ),
  );
  runSql(
    `BEGIN;
CREATE TEMP TABLE target_attendance ON COMMIT DROP AS ${targets};
CREATE TEMP TABLE target_wage_files ON COMMIT DROP AS
  SELECT id FROM wage_generated_files
   WHERE attendance_import_id IN (SELECT id FROM target_attendance);
DELETE FROM correction_feedback
 WHERE attendance_import_id IN (SELECT id FROM target_attendance);
DELETE FROM async_jobs
 WHERE attendance_import_id IN (SELECT id FROM target_attendance)
    OR wage_generated_file_id IN (SELECT id FROM target_wage_files);
DELETE FROM wage_generated_files WHERE id IN (SELECT id FROM target_wage_files);
DELETE FROM attendance_import_audit_events
 WHERE attendance_import_id IN (SELECT id FROM target_attendance);
DELETE FROM attendance_imports WHERE id IN (SELECT id FROM target_attendance);
COMMIT;`,
    variables,
  );
  await removeStoredFiles(storagePaths);
  for (const attendanceImportId of attendanceImportIds) {
    await removeOwnedDirectory("attendance_imports", attendanceImportId);
  }
}

/**
 * Removes imports this run created and already deleted through the API, which
 * keeps a tombstone row (`deleted_at`, new SHA) plus its audit row. Live
 * imports are refused, and nothing in storage is touched: the API delete has
 * already removed the containers and files, which may carry real numbers.
 */
export function purgeDeletedImports(importIds: string[]): void {
  const variables = { import_ids: listVariable(importIds) };
  const live = lines(
    runSql(
      `SELECT id FROM import_files
 WHERE id = ANY(string_to_array(:'import_ids', ',')) AND deleted_at IS NULL;`,
      variables,
    ),
  );
  expect(live, "imports to purge must already be deleted through the API").toEqual([]);
  runSql(
    `BEGIN;
CREATE TEMP TABLE target_imports ON COMMIT DROP AS
  SELECT id FROM import_files
   WHERE id = ANY(string_to_array(:'import_ids', ',')) AND deleted_at IS NOT NULL;
DELETE FROM correction_feedback WHERE import_file_id IN (SELECT id FROM target_imports);
DELETE FROM async_jobs WHERE import_file_id IN (SELECT id FROM target_imports);
DELETE FROM parser_profile_audit_events
 WHERE import_file_id IN (SELECT id FROM target_imports);
DELETE FROM import_files WHERE id IN (SELECT id FROM target_imports);
COMMIT;`,
    variables,
  );
}

/**
 * Deletes unloading-wage settlements by the IDs the API returned to this run,
 * with their worker/line rows (cascade), files and audit rows. Run it before
 * `cleanupContainerFixtures`, which removes the pay containers they cover.
 */
export async function cleanupUnloadingWageSettlements(
  settlementIds: string[],
): Promise<void> {
  const variables = { settlement_ids: listVariable(settlementIds) };
  const storagePaths = lines(
    runSql(
      `SELECT storage_path FROM wage_generated_files
 WHERE unloading_wage_settlement_id = ANY(string_to_array(:'settlement_ids', ','))
   AND storage_path IS NOT NULL;`,
      variables,
    ),
  );
  runSql(
    `BEGIN;
CREATE TEMP TABLE target_settlements ON COMMIT DROP AS
  SELECT id FROM unloading_wage_settlements
   WHERE id = ANY(string_to_array(:'settlement_ids', ','));
CREATE TEMP TABLE target_wage_files ON COMMIT DROP AS
  SELECT id FROM wage_generated_files
   WHERE unloading_wage_settlement_id IN (SELECT id FROM target_settlements);
DELETE FROM correction_feedback
 WHERE unloading_wage_settlement_id IN (SELECT id FROM target_settlements);
DELETE FROM async_jobs
 WHERE wage_generated_file_id IN (SELECT id FROM target_wage_files);
DELETE FROM wage_generated_files WHERE id IN (SELECT id FROM target_wage_files);
DELETE FROM unloading_wage_settlements WHERE id IN (SELECT id FROM target_settlements);
COMMIT;`,
    variables,
  );
  await removeStoredFiles(storagePaths);
}

/** Deletes unloading workers by the IDs the API returned to this run. */
export function cleanupUnloadingWorkers(workerIds: string[]): void {
  runSql(
    `BEGIN;
DELETE FROM unloader_assignments
 WHERE unloading_worker_id = ANY(string_to_array(:'worker_ids', ','));
DELETE FROM unloading_workers
 WHERE id = ANY(string_to_array(:'worker_ids', ','));
COMMIT;`,
    { worker_ids: listVariable(workerIds) },
  );
}

/** Deletes the temporary users and roles a spec created for permission checks. */
export function cleanupTestActors(input: {
  emails: string[];
  roleCodes: string[];
}): void {
  runSql(
    `BEGIN;
CREATE TEMP TABLE target_users ON COMMIT DROP AS
  SELECT id FROM users WHERE email = ANY(string_to_array(:'emails', ','));
DELETE FROM auth_audit_events
 WHERE user_id IN (SELECT id FROM target_users)
    OR actor_user_id IN (SELECT id FROM target_users);
DELETE FROM users WHERE id IN (SELECT id FROM target_users);
DELETE FROM roles WHERE code = ANY(string_to_array(:'role_codes', ','));
COMMIT;`,
    {
      emails: listVariable(input.emails.map((email) => email.toLowerCase())),
      role_codes: listVariable(input.roleCodes),
    },
  );
}

export async function expectStoredFileMissing(storagePath: string): Promise<void> {
  await expect(
    readFile(assertInStorage(storagePath)),
    "stored fixture file was not removed",
  ).rejects.toMatchObject({ code: "ENOENT" });
}

async function removeStoredFiles(storagePaths: string[]): Promise<void> {
  // Validate every path before touching the first file.
  for (const storagePath of storagePaths.map(assertInStorage)) {
    try {
      await unlink(storagePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await removeEmptyParents(storagePath);
  }
}

/**
 * The API keeps manifests and superseded attempts next to the current file, in
 * a directory named after the container or attendance import.
 */
async function removeOwnedDirectory(
  area: "attendance_imports" | "labels" | "reports",
  owner: string,
): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{7,}$/.test(owner)) {
    throw new Error(`Unsafe E2E storage owner: ${JSON.stringify(owner)}`);
  }
  await rm(path.posix.join(STORAGE_ROOT, area, owner), {
    force: true,
    recursive: true,
  });
}

/** Removes empty per-file directories, never a top-level storage directory. */
async function removeEmptyParents(storagePath: string): Promise<void> {
  let directory = path.posix.dirname(storagePath);
  while (
    path.posix.relative(STORAGE_ROOT, directory).split("/").length > 1
  ) {
    try {
      await rmdir(directory);
    } catch {
      return;
    }
    directory = path.posix.dirname(directory);
  }
}

function assertInStorage(storagePath: string): string {
  const resolved = path.posix.resolve(storagePath);
  if (!resolved.startsWith(STORAGE_ROOT)) {
    throw new Error(`E2E fixture path is outside storage: ${resolved}`);
  }
  return resolved;
}

function singleStoragePath(output: string): string {
  const paths = lines(output);
  expect(paths, "exactly one stored path for the fixture").toHaveLength(1);
  return assertInStorage(paths[0]!);
}

// The age limit keeps older records that happen to share a number out of reach.
const TARGET_CONTAINERS_SQL = `CREATE TEMP TABLE target_containers ON COMMIT DROP AS
  SELECT id, import_file_id FROM containers
   WHERE (container_no = ANY(string_to_array(:'container_nos', ','))
          AND created_at > NOW() - INTERVAL '1 day')
      OR import_file_id = ANY(string_to_array(:'import_ids', ','));
CREATE TEMP TABLE target_imports ON COMMIT DROP AS
  SELECT id FROM import_files
   WHERE id IN (SELECT import_file_id FROM target_containers)
      OR id = ANY(string_to_array(:'import_ids', ','))
      OR (original_filename = ANY(string_to_array(:'import_filenames', ','))
          AND created_at > NOW() - INTERVAL '1 day');`;

function insertSql(table: string, columns: string, values: string[]): string {
  return `INSERT INTO ${table} (
  ${columns}
) VALUES
${values.join(",\n")};`;
}

function timestampSql(row: StoredFileFixture): string {
  return row.createdOffsetMinutes
    ? `NOW() + INTERVAL '${row.createdOffsetMinutes} minutes'`
    : "NOW()";
}

function optionalText(value: string | undefined): string {
  return value === undefined ? "NULL" : sqlText(value);
}

function listVariable(values: string[]): string {
  for (const value of values) {
    if (!value || value.includes(",")) {
      throw new Error(`Unsupported E2E fixture key: ${JSON.stringify(value)}`);
    }
  }
  return values.join(",");
}

function lines(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for E2E fixtures.`);
  return value;
}
