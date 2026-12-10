import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Prisma, PrismaClient } from '../generated/prisma/client';
import type { ParserProfileWorkerService } from '../parser-learning-cases/parser-profile-worker.service';
import type { WorkerParserService } from './worker-parser.service';
import {
  sanitizeShipmentWarnings,
  shipmentLineFields,
  weightKgText,
  type ShipmentLineFields,
} from './shipment-line-fields';

/**
 * AMZ-POD-03 historical backfill of the ContainerLine shipment columns.
 *
 * - Re-parses the preserved original Excel with the current parser (the
 *   built-in parser, or the container's own parser-profile version) and aligns
 *   lines by `lineNo` = parsed `rowNumber`.
 * - A line is written only when its stored destination and cartons still
 *   equal the re-parsed line; anything else is reported, never guessed.
 * - Writes only `fba_shipment_id`, `reference_no`, `weight_kg` and
 *   `shipment_warnings`. `updated_at` is kept so every other column, including
 *   timestamps, is byte-identical before and after.
 * - Idempotent: a line whose columns already hold the re-parsed values is
 *   counted as unchanged, so a second run writes 0 lines.
 * - Soft-deleted imports are out of scope.
 */

export const SHIPMENT_FIELDS_BACKFILL_VERSION = 'shipment-fields-backfill-v1';

export const BACKFILL_CONTAINER_SKIP_CODES = [
  'BACKFILL_SOURCE_MISSING',
  'BACKFILL_SOURCE_OUTSIDE_STORAGE',
  'BACKFILL_SOURCE_SHA_MISMATCH',
  'BACKFILL_SOURCE_MANUAL',
  'BACKFILL_PROFILE_VERSION_MISSING',
  'BACKFILL_PARSE_FAILED',
] as const;
export const BACKFILL_LINE_SKIP_CODES = ['BACKFILL_LINE_MISMATCH'] as const;

export type BackfillContainerSkipCode =
  (typeof BACKFILL_CONTAINER_SKIP_CODES)[number];
export type BackfillLineSkipCode = (typeof BACKFILL_LINE_SKIP_CODES)[number];

export interface BackfillParsedPayload {
  lines: unknown[] | null;
}

export interface ShipmentFieldsBackfillDeps {
  prisma: PrismaClient;
  storageRoot: string;
  /** Built-in parser (`unloading-worker parse-file`). */
  parseBuiltIn(inputFile: string): Promise<BackfillParsedPayload>;
  /** Parser-profile engine (`unloading-worker profile-execute`). */
  executeProfile(
    inputFile: string,
    mappingDefinition: Record<string, unknown>,
    replayInputHash: string,
  ): Promise<BackfillParsedPayload>;
}

/** Adapts the API's worker services to the backfill's parse contract. */
export function workerBackfillParsers(
  builtInWorker: Pick<WorkerParserService, 'parseFile'>,
  profileWorker: Pick<ParserProfileWorkerService, 'executeMapping'>,
): Pick<ShipmentFieldsBackfillDeps, 'parseBuiltIn' | 'executeProfile'> {
  return {
    parseBuiltIn: async (inputFile) => {
      const payload = await builtInWorker.parseFile(inputFile);
      const lines = payload.parsed_result?.lines;
      return { lines: Array.isArray(lines) ? lines : null };
    },
    executeProfile: async (inputFile, mapping, replayInputHash) => {
      const execution = await profileWorker.executeMapping(
        inputFile,
        mapping,
        replayInputHash,
      );
      const lines = execution.result?.lines;
      return {
        lines:
          execution.issues.length === 0 && Array.isArray(lines) ? lines : null,
      };
    },
  };
}

export interface BackfillContainerFinding {
  containerId: string;
  importFileId: string | null;
  parserSourceKind: string;
  code: BackfillContainerSkipCode | BackfillLineSkipCode | 'BACKFILL_OK';
  linesScanned: number;
  linesWritten: number;
  linesPending: number;
  linesUnchanged: number;
  linesMismatched: number;
}

export interface ShipmentFieldsBackfillReport {
  contractVersion: typeof SHIPMENT_FIELDS_BACKFILL_VERSION;
  mode: 'dry-run' | 'apply';
  containersScanned: number;
  containersProcessed: number;
  containersSkipped: number;
  linesScanned: number;
  linesWritten: number;
  linesPending: number;
  linesUnchanged: number;
  linesSkipped: number;
  /** Container-level skip codes count containers. */
  containerSkipReasons: Record<BackfillContainerSkipCode, number>;
  /** Line-level skip codes count lines. */
  lineSkipReasons: Record<BackfillLineSkipCode, number>;
  /** Ids, codes and counts only: never business values. */
  findings: BackfillContainerFinding[];
}

interface ScopedContainer {
  id: string;
  importFileId: string | null;
  parserSourceKind: string;
  parserProfileVersionId: string | null;
  importFile: { storedPath: string; fileSha256: string } | null;
}

interface StoredLine {
  id: string;
  lineNo: number;
  destinationCode: string | null;
  cartons: number | null;
  fbaShipmentId: string | null;
  referenceNo: string | null;
  weightKg: unknown;
  shipmentWarnings: unknown;
  updatedAt: Date;
}

type ContainerOutcome =
  | { kind: 'skip'; code: BackfillContainerSkipCode }
  | { kind: 'parsed'; lines: unknown[] };

export async function runShipmentFieldsBackfill(
  deps: ShipmentFieldsBackfillDeps,
  options: { apply: boolean; containerIds?: string[] },
): Promise<ShipmentFieldsBackfillReport> {
  const report: ShipmentFieldsBackfillReport = {
    contractVersion: SHIPMENT_FIELDS_BACKFILL_VERSION,
    mode: options.apply ? 'apply' : 'dry-run',
    containersScanned: 0,
    containersProcessed: 0,
    containersSkipped: 0,
    linesScanned: 0,
    linesWritten: 0,
    linesPending: 0,
    linesUnchanged: 0,
    linesSkipped: 0,
    containerSkipReasons: Object.fromEntries(
      BACKFILL_CONTAINER_SKIP_CODES.map((code) => [code, 0]),
    ) as Record<BackfillContainerSkipCode, number>,
    lineSkipReasons: Object.fromEntries(
      BACKFILL_LINE_SKIP_CODES.map((code) => [code, 0]),
    ) as Record<BackfillLineSkipCode, number>,
    findings: [],
  };

  const containers = (await deps.prisma.container.findMany({
    where: {
      ...(options.containerIds ? { id: { in: options.containerIds } } : {}),
      OR: [{ importFileId: null }, { importFile: { deletedAt: null } }],
    },
    select: {
      id: true,
      importFileId: true,
      parserSourceKind: true,
      parserProfileVersionId: true,
      importFile: { select: { storedPath: true, fileSha256: true } },
    },
    orderBy: { id: 'asc' },
  })) as ScopedContainer[];

  for (const container of containers) {
    report.containersScanned += 1;
    const lineCount = await deps.prisma.containerLine.count({
      where: { containerId: container.id },
    });
    const finding: BackfillContainerFinding = {
      containerId: container.id,
      importFileId: container.importFileId,
      parserSourceKind: container.parserSourceKind,
      code: 'BACKFILL_OK',
      linesScanned: lineCount,
      linesWritten: 0,
      linesPending: 0,
      linesUnchanged: 0,
      linesMismatched: 0,
    };
    report.linesScanned += lineCount;

    const outcome = await parseContainerSource(deps, container);
    if (outcome.kind === 'skip') {
      finding.code = outcome.code;
      report.containersSkipped += 1;
      report.containerSkipReasons[outcome.code] += 1;
      report.linesSkipped += lineCount;
      report.findings.push(finding);
      continue;
    }

    const parsedByRow = indexParsedLines(outcome.lines);
    const applyLines = async (
      client: Prisma.TransactionClient | PrismaClient,
    ): Promise<void> => {
      const storedLines = (await client.containerLine.findMany({
        where: { containerId: container.id },
        select: {
          id: true,
          lineNo: true,
          destinationCode: true,
          cartons: true,
          fbaShipmentId: true,
          referenceNo: true,
          weightKg: true,
          shipmentWarnings: true,
          updatedAt: true,
        },
        orderBy: { lineNo: 'asc' },
      })) as StoredLine[];
      for (const stored of storedLines) {
        const parsed = parsedByRow.get(stored.lineNo);
        if (!parsed || !sameSourceLine(stored, parsed)) {
          finding.linesMismatched += 1;
          continue;
        }
        const desired = shipmentLineFields(parsed);
        if (sameShipmentValues(stored, desired)) {
          finding.linesUnchanged += 1;
          continue;
        }
        if (!options.apply) {
          finding.linesPending += 1;
          continue;
        }
        const written = await client.containerLine.updateMany({
          // updatedAt doubles as an optimistic-concurrency guard.
          where: { id: stored.id, updatedAt: stored.updatedAt },
          data: {
            fbaShipmentId: desired.fbaShipmentId,
            referenceNo: desired.referenceNo,
            weightKg: desired.weightKg,
            shipmentWarnings:
              desired.shipmentWarnings as unknown as Prisma.InputJsonValue,
            updatedAt: stored.updatedAt,
          },
        });
        if (written.count === 1) finding.linesWritten += 1;
        else finding.linesMismatched += 1;
      }
    };

    if (options.apply) {
      await deps.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          `${SHIPMENT_FIELDS_BACKFILL_VERSION}:${container.id}`,
        );
        await applyLines(tx);
      });
    } else {
      await applyLines(deps.prisma);
    }

    if (finding.linesMismatched > 0) finding.code = 'BACKFILL_LINE_MISMATCH';
    report.containersProcessed += 1;
    report.linesWritten += finding.linesWritten;
    report.linesPending += finding.linesPending;
    report.linesUnchanged += finding.linesUnchanged;
    report.linesSkipped += finding.linesMismatched;
    report.lineSkipReasons.BACKFILL_LINE_MISMATCH += finding.linesMismatched;
    report.findings.push(finding);
  }

  return report;
}

async function parseContainerSource(
  deps: ShipmentFieldsBackfillDeps,
  container: ScopedContainer,
): Promise<ContainerOutcome> {
  if (
    !container.importFile ||
    (container.parserSourceKind !== 'BUILT_IN' &&
      container.parserSourceKind !== 'PROFILE')
  ) {
    return { kind: 'skip', code: 'BACKFILL_SOURCE_MANUAL' };
  }

  const sourceCheck = await verifiedSourcePath(
    deps.storageRoot,
    container.importFile.storedPath,
    container.importFile.fileSha256,
  );
  if ('code' in sourceCheck) return { kind: 'skip', code: sourceCheck.code };

  try {
    if (container.parserSourceKind === 'BUILT_IN') {
      const payload = await deps.parseBuiltIn(sourceCheck.path);
      return payload.lines
        ? { kind: 'parsed', lines: payload.lines }
        : { kind: 'skip', code: 'BACKFILL_PARSE_FAILED' };
    }

    const profile = container.parserProfileVersionId
      ? await deps.prisma.parserProfileVersion.findUnique({
          where: { id: container.parserProfileVersionId },
          select: { id: true, mappingDefinition: true },
        })
      : null;
    if (!profile || !isRecord(profile.mappingDefinition)) {
      return { kind: 'skip', code: 'BACKFILL_PROFILE_VERSION_MISSING' };
    }
    const replayInputHash = createHash('sha256')
      .update(
        JSON.stringify({
          purpose: SHIPMENT_FIELDS_BACKFILL_VERSION,
          importFileSha256: immutableSha(container.importFile.fileSha256),
          profileVersionId: profile.id,
        }),
      )
      .digest('hex');
    const payload = await deps.executeProfile(
      sourceCheck.path,
      profile.mappingDefinition,
      replayInputHash,
    );
    return payload.lines
      ? { kind: 'parsed', lines: payload.lines }
      : { kind: 'skip', code: 'BACKFILL_PARSE_FAILED' };
  } catch {
    return { kind: 'skip', code: 'BACKFILL_PARSE_FAILED' };
  }
}

async function verifiedSourcePath(
  storageRoot: string,
  storedPath: string,
  fileSha256: string,
): Promise<{ path: string } | { code: BackfillContainerSkipCode }> {
  let rootReal: string;
  let fileReal: string;
  try {
    rootReal = await realpath(resolve(storageRoot));
    fileReal = await realpath(resolve(rootReal, storedPath));
  } catch {
    return { code: 'BACKFILL_SOURCE_MISSING' };
  }
  if (!fileReal.startsWith(`${rootReal}${sep}`)) {
    return { code: 'BACKFILL_SOURCE_OUTSIDE_STORAGE' };
  }
  try {
    const fileStat = await stat(fileReal);
    if (!fileStat.isFile()) return { code: 'BACKFILL_SOURCE_MISSING' };
    if ((await sha256File(fileReal)) !== immutableSha(fileSha256)) {
      return { code: 'BACKFILL_SOURCE_SHA_MISMATCH' };
    }
  } catch {
    return { code: 'BACKFILL_SOURCE_MISSING' };
  }
  return { path: fileReal };
}

function indexParsedLines(
  lines: unknown[],
): Map<number, Record<string, unknown>> {
  const byRow = new Map<number, Record<string, unknown>>();
  const duplicates = new Set<number>();
  lines.forEach((value, index) => {
    if (!isRecord(value)) return;
    const rowNumber = Number(value.rowNumber ?? index + 1);
    const key =
      Number.isSafeInteger(rowNumber) && rowNumber > 0 ? rowNumber : index + 1;
    if (byRow.has(key)) duplicates.add(key);
    byRow.set(key, value);
  });
  // Two parsed lines claiming one row cannot be aligned without guessing.
  for (const key of duplicates) byRow.delete(key);
  return byRow;
}

function sameSourceLine(
  stored: StoredLine,
  parsed: Record<string, unknown>,
): boolean {
  return (
    trimmed(stored.destinationCode) === trimmed(parsed.destinationCode) &&
    stored.cartons === integerOrNull(parsed.cartons ?? parsed.totalCartons)
  );
}

function sameShipmentValues(
  stored: StoredLine,
  desired: ShipmentLineFields,
): boolean {
  return (
    stored.shipmentWarnings !== null &&
    stored.fbaShipmentId === desired.fbaShipmentId &&
    stored.referenceNo === desired.referenceNo &&
    weightKgText(stored.weightKg) === desired.weightKg &&
    JSON.stringify(sanitizeShipmentWarnings(stored.shipmentWarnings)) ===
      JSON.stringify(desired.shipmentWarnings)
  );
}

function trimmed(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function integerOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

function immutableSha(value: string): string {
  const match = value.match(/[a-f0-9]{64}$/iu);
  return match?.[0]?.toLowerCase() ?? '';
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
