import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import {
  runShipmentFieldsBackfill,
  workerBackfillParsers,
  type ShipmentFieldsBackfillReport,
} from './../src/imports/shipment-fields-backfill';
import { WorkerParserService } from './../src/imports/worker-parser.service';
import { ParserProfileWorkerService } from './../src/parser-learning-cases/parser-profile-worker.service';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  authHeaderFor,
  configureAuthTestEnv,
  type AuthTestUser,
} from './auth-test-helpers';

/**
 * AMZ-POD-03 acceptance 2-4 against real PostgreSQL and real samples.
 * The backfill is scoped to this run's containers so the shared local
 * database is never touched outside the test rows. Assertions use counts,
 * equality with parser output and snapshots; no business value is printed.
 */
describe('Shipment field persistence and historical backfill (e2e, real PostgreSQL)', () => {
  jest.setTimeout(240_000);

  const samples = resolve(
    __dirname,
    '..',
    '..',
    '..',
    'samples',
    'unloading-plans',
  );
  const fixtures = {
    // 17 lines, 16 FBA, two REFERENCE_MISSING shipment warnings.
    warnings: join(samples, 'EGSU0078026 UNLOADING PLAN.xlsx'),
    // 26 lines, all with FBA, Ref# and weight. One line is altered below to
    // prove that a line that no longer matches its source is not guessed.
    mismatch: join(samples, 'EGSU9226633 UNLOADING PLAN.xlsx'),
    // Bestar receiving report: the parser has no shipment columns (nulls).
    bestar: join(samples, '137675 JXJU3246131  PO#3404  BESTAR.xlsx'),
    // Original file removed from storage: BACKFILL_SOURCE_MISSING.
    missing: join(samples, 'SMCU1257519 UNLOADING PLAN.xlsx'),
    // Soft-deleted import: out of scope.
    deleted: join(samples, 'TXGU5580229 UNLOADING PLAN.xlsx'),
  };

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let priorStorageRoot: string | undefined;
  let runId: string;
  let office: AuthTestUser;
  const importIds: string[] = [];
  const containerIds: string[] = [];
  const containerByKey: Record<string, string> = {};

  beforeAll(async () => {
    configureAuthTestEnv();
    runId = randomUUID().replaceAll('-', '').slice(0, 12);
    priorStorageRoot = process.env.STORAGE_ROOT;
    storageRoot = await mkdtemp(join(tmpdir(), `amzpod03-storage-${runId}-`));
    process.env.STORAGE_ROOT = storageRoot;

    const runtimeRequire = createRequire(__filename);
    const { PrismaClient: RealPrismaClient } = runtimeRequire(
      '../dist/src/generated/prisma/client.js',
    );
    prisma = new RealPrismaClient({
      adapter: new PrismaPg(process.env.DATABASE_URL!),
    });
    await prisma.$connect();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    office = await createOfficeActor();

    for (const [key, fixture] of Object.entries(fixtures)) {
      const uploaded = await request(app.getHttpServer())
        .post('/api/imports')
        .set('Authorization', authHeaderFor(office))
        .attach('file', fixture);
      // A shared local database may already hold the same real file (SHA-256
      // duplicate). Reuse is not allowed: the run must own its rows.
      expect(uploaded.status).toBe(201);
      importIds.push(uploaded.body.id);
      const parsed = await request(app.getHttpServer())
        .post(`/api/imports/${uploaded.body.id}/parse`)
        .set('Authorization', authHeaderFor(office))
        .send({})
        .expect(201);
      expect(parsed.body.containers).toHaveLength(1);
      containerByKey[key] = parsed.body.containers[0].id;
      containerIds.push(parsed.body.containers[0].id);
    }
  });

  afterAll(async () => {
    if (prisma) {
      if (containerIds.length) {
        await prisma.correctionFeedback.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.containerLine.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.containerDestination.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.container.deleteMany({
          where: { id: { in: containerIds } },
        });
      }
      if (importIds.length) {
        await prisma.correctionFeedback.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.parserProfileAuditEvent.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.importFile.deleteMany({
          where: { id: { in: importIds } },
        });
      }
      if (office) {
        await prisma.userRoleAssignment.deleteMany({
          where: { userId: office.id },
        });
        await prisma.user.deleteMany({ where: { id: office.id } });
      }
    }
    if (app) await app.close();
    if (prisma) await prisma.$disconnect();
    if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
    if (priorStorageRoot === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = priorStorageRoot;
  });

  it('writes the parsed shipment fields on import, backfills history once, and never touches other columns', async () => {
    // Acceptance 2: newly imported real samples equal the parsed JSON.
    const worker = app.get(WorkerParserService);
    const expectedByContainer: Record<string, Map<number, ExpectedLine>> = {};
    for (const key of ['warnings', 'mismatch', 'bestar', 'missing']) {
      const payload = await worker.parseFile(
        fixtures[key as keyof typeof fixtures],
      );
      const expected = new Map<number, ExpectedLine>();
      for (const line of payload.parsed_result?.lines ?? []) {
        expected.set(Number(line.rowNumber), {
          fbaShipmentId: (line.fbaShipmentId as string | null) ?? null,
          referenceNo: (line.referenceNo as string | null) ?? null,
          weightKg:
            typeof line.weightKg === 'number' ? line.weightKg.toFixed(3) : null,
          shipmentWarnings: (line.shipmentWarnings as unknown[]) ?? [],
        });
      }
      expectedByContainer[containerByKey[key]] = expected;
    }
    await expectColumnsEqualParsed(expectedByContainer);
    const counts = await lineCounts();
    expect(counts[containerByKey.warnings]).toEqual({ lines: 17, fba: 16 });
    expect(counts[containerByKey.mismatch]).toEqual({ lines: 26, fba: 26 });
    expect(counts[containerByKey.bestar].fba).toBe(0);

    // Historical state: rows written before the migration have NULL columns.
    // Raw SQL leaves updated_at alone, like a real pre-migration row.
    await prisma.$executeRawUnsafe(
      `UPDATE container_lines
          SET fba_shipment_id = NULL, reference_no = NULL,
              weight_kg = NULL, shipment_warnings = NULL
        WHERE container_id = ANY($1::text[])`,
      containerIds,
    );
    // One historical line no longer equals its source row.
    await prisma.$executeRawUnsafe(
      `UPDATE container_lines SET cartons = cartons + 1
        WHERE id = (SELECT id FROM container_lines
                     WHERE container_id = $1 ORDER BY line_no LIMIT 1)`,
      containerByKey.mismatch,
    );
    // Original file missing from storage.
    const missingImport = await prisma.importFile.findUniqueOrThrow({
      where: { id: importIds[Object.keys(fixtures).indexOf('missing')] },
    });
    await unlink(missingImport.storedPath);
    // Soft-deleted import (rule 4): its container is outside the scope.
    await prisma.importFile.update({
      where: { id: importIds[Object.keys(fixtures).indexOf('deleted')] },
      data: { deletedAt: new Date() },
    });

    const before = await snapshotOtherColumns();
    const deps = {
      prisma,
      storageRoot,
      ...workerBackfillParsers(
        worker,
        app.get(ParserProfileWorkerService, { strict: false }),
      ),
    };

    const dryRun = await runShipmentFieldsBackfill(deps, {
      apply: false,
      containerIds,
    });
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      containersScanned: 4,
      linesWritten: 0,
      linesPending: 17 + 25 + counts[containerByKey.bestar].lines,
    });
    expect(await nonNullShipmentLines()).toBe(0);

    const first = await runShipmentFieldsBackfill(deps, {
      apply: true,
      containerIds,
    });
    expectReport(first, {
      linesWritten: 17 + 25 + counts[containerByKey.bestar].lines,
    });
    expect(
      first.findings.find(
        (item) => item.containerId === containerByKey.missing,
      ),
    ).toMatchObject({ code: 'BACKFILL_SOURCE_MISSING', linesWritten: 0 });
    expect(
      first.findings.find(
        (item) => item.containerId === containerByKey.mismatch,
      ),
    ).toMatchObject({
      code: 'BACKFILL_LINE_MISMATCH',
      linesWritten: 25,
      linesMismatched: 1,
    });
    expect(
      first.findings.some(
        (item) => item.containerId === containerByKey.deleted,
      ),
    ).toBe(false);

    // Backfilled values equal the parser output, except the lines the
    // backfill refused to guess (missing source, mismatched line).
    const mismatchFirstLine = Math.min(
      ...expectedByContainer[containerByKey.mismatch].keys(),
    );
    expectedByContainer[containerByKey.mismatch].set(mismatchFirstLine, NULLS);
    for (const row of expectedByContainer[containerByKey.missing].keys()) {
      expectedByContainer[containerByKey.missing].set(row, NULLS);
    }
    await expectColumnsEqualParsed(expectedByContainer);

    // Acceptance 3: other columns (and updated_at) are byte-identical.
    expect(await snapshotOtherColumns()).toEqual(before);

    const second = await runShipmentFieldsBackfill(deps, {
      apply: true,
      containerIds,
    });
    expectReport(second, { linesWritten: 0 });
    expect(second.linesUnchanged).toBe(first.linesWritten);
    expect(await snapshotOtherColumns()).toEqual(before);
  });

  it('backfills a historical .xls import from its preserved original (FILE-UPLOAD-02)', async () => {
    // LibreOffice conversion of a real .xlsx (worker tests/fixtures/xls_equivalence).
    const xlsFixture = resolve(
      samples,
      '..',
      'xls-equivalence',
      'DRYU9800413 - Unloading Plan.xls',
    );
    const uploaded = await request(app.getHttpServer())
      .post('/api/imports')
      .set('Authorization', authHeaderFor(office))
      .attach('file', xlsFixture)
      .expect(201);
    importIds.push(uploaded.body.id);
    expect(uploaded.body.originalFilename.endsWith('.xls')).toBe(true);
    const parsed = await request(app.getHttpServer())
      .post(`/api/imports/${uploaded.body.id}/parse`)
      .set('Authorization', authHeaderFor(office))
      .send({})
      .expect(201);
    expect(parsed.body.containers).toHaveLength(1);
    const containerId: string = parsed.body.containers[0].id;
    containerIds.push(containerId);

    const worker = app.get(WorkerParserService);
    const payload = await worker.parseFile(xlsFixture);
    const expected = new Map<number, ExpectedLine>();
    for (const line of payload.parsed_result?.lines ?? []) {
      expected.set(Number(line.rowNumber), {
        fbaShipmentId: (line.fbaShipmentId as string | null) ?? null,
        referenceNo: (line.referenceNo as string | null) ?? null,
        weightKg:
          typeof line.weightKg === 'number' ? line.weightKg.toFixed(3) : null,
        shipmentWarnings: (line.shipmentWarnings as unknown[]) ?? [],
      });
    }
    expect(expected.size).toBeGreaterThan(0);
    expect(
      [...expected.values()].some((line) => line.fbaShipmentId !== null),
    ).toBe(true);
    await expectColumnsEqualParsed({ [containerId]: expected });

    // Historical state: shipment columns were empty before AMZ-POD-03.
    await prisma.$executeRawUnsafe(
      `UPDATE container_lines
          SET fba_shipment_id = NULL, reference_no = NULL,
              weight_kg = NULL, shipment_warnings = NULL
        WHERE container_id = $1`,
      containerId,
    );
    const deps = {
      prisma,
      storageRoot,
      ...workerBackfillParsers(
        worker,
        app.get(ParserProfileWorkerService, { strict: false }),
      ),
    };
    const dryRun = await runShipmentFieldsBackfill(deps, {
      apply: false,
      containerIds: [containerId],
    });
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      containersScanned: 1,
      linesWritten: 0,
      linesPending: expected.size,
    });
    const applied = await runShipmentFieldsBackfill(deps, {
      apply: true,
      containerIds: [containerId],
    });
    expect(applied).toMatchObject({
      mode: 'apply',
      containersScanned: 1,
      containersProcessed: 1,
      containersSkipped: 0,
      linesWritten: expected.size,
      linesPending: 0,
    });
    await expectColumnsEqualParsed({ [containerId]: expected });
  });

  interface ExpectedLine {
    fbaShipmentId: string | null;
    referenceNo: string | null;
    weightKg: string | null;
    shipmentWarnings: unknown[] | null;
  }

  const NULLS: ExpectedLine = {
    fbaShipmentId: null,
    referenceNo: null,
    weightKg: null,
    shipmentWarnings: null,
  };

  function expectReport(
    report: ShipmentFieldsBackfillReport,
    expected: { linesWritten: number },
  ): void {
    // Acceptance 4: a missing original is a counted code, not an exception.
    expect(report).toMatchObject({
      mode: 'apply',
      containersScanned: 4,
      containersProcessed: 3,
      containersSkipped: 1,
      linesWritten: expected.linesWritten,
      linesPending: 0,
      containerSkipReasons: expect.objectContaining({
        BACKFILL_SOURCE_MISSING: 1,
        BACKFILL_PARSE_FAILED: 0,
      }),
      lineSkipReasons: { BACKFILL_LINE_MISMATCH: 1 },
    });
    // The report carries ids, codes and counts only.
    expect(JSON.stringify(report)).not.toMatch(/FBA[0-9A-Z]{6,}/u);
  }

  async function expectColumnsEqualParsed(
    expectedByContainer: Record<string, Map<number, ExpectedLine>>,
  ): Promise<void> {
    for (const [containerId, expected] of Object.entries(expectedByContainer)) {
      const rows = await prisma.containerLine.findMany({
        where: { containerId },
        orderBy: { lineNo: 'asc' },
      });
      expect(rows).toHaveLength(expected.size);
      for (const row of rows) {
        const want = expected.get(row.lineNo);
        expect(want).toBeDefined();
        expect({
          fbaShipmentId: row.fbaShipmentId,
          referenceNo: row.referenceNo,
          weightKg: row.weightKg === null ? null : row.weightKg.toFixed(3),
          shipmentWarnings: row.shipmentWarnings,
        }).toEqual(want);
      }
    }
  }

  async function lineCounts(): Promise<
    Record<string, { lines: number; fba: number }>
  > {
    const result: Record<string, { lines: number; fba: number }> = {};
    for (const containerId of containerIds) {
      result[containerId] = {
        lines: await prisma.containerLine.count({ where: { containerId } }),
        fba: await prisma.containerLine.count({
          where: { containerId, fbaShipmentId: { not: null } },
        }),
      };
    }
    return result;
  }

  async function nonNullShipmentLines(): Promise<number> {
    return prisma.containerLine.count({
      where: {
        containerId: { in: containerIds },
        OR: [
          { fbaShipmentId: { not: null } },
          { referenceNo: { not: null } },
          { weightKg: { not: null } },
        ],
      },
    });
  }

  async function snapshotOtherColumns(): Promise<unknown> {
    const [lines, containers, destinations] = await Promise.all([
      prisma.$queryRawUnsafe(
        `SELECT id, container_id, line_no, destination_code, destination_type,
                cartons, volume::text AS volume, raw_json::text AS raw_json,
                warnings::text AS warnings, errors::text AS errors,
                created_at, updated_at
           FROM container_lines WHERE container_id = ANY($1::text[])
          ORDER BY id`,
        containerIds,
      ),
      prisma.$queryRawUnsafe(
        `SELECT to_jsonb(c)::text AS row FROM containers c
          WHERE id = ANY($1::text[]) ORDER BY id`,
        containerIds,
      ),
      prisma.$queryRawUnsafe(
        `SELECT to_jsonb(d)::text AS row FROM container_destinations d
          WHERE container_id = ANY($1::text[]) ORDER BY id`,
        containerIds,
      ),
    ]);
    return { lines, containers, destinations };
  }

  async function createOfficeActor(): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'OFFICE' },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `amzpod03-office-${runId}`;
    const email = `${id}@example.invalid`;
    await prisma.user.create({
      data: {
        id,
        email,
        name: 'OFFICE AMZPOD03',
        role: 'OFFICE',
        isActive: true,
        roleAssignments: { create: { id: `${id}-role`, roleId: role.id } },
      },
    });
    return {
      id,
      email,
      name: 'OFFICE AMZPOD03',
      role: 'OFFICE',
      isActive: true,
      roleAssignments: [
        {
          role: {
            code: 'OFFICE',
            isActive: true,
            permissions: role.permissions.map(
              (item: { permission: { code: string } }) => ({
                permission: { code: item.permission.code },
              }),
            ),
          },
        },
      ],
    };
  }
});
