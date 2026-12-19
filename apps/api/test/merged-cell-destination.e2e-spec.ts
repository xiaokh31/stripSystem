import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  authHeaderFor,
  configureAuthTestEnv,
  type AuthTestUser,
} from './auth-test-helpers';

/**
 * FILE-UPLOAD-04 against real PostgreSQL, the real worker and the real sample
 * `UETU7421343 UNLOADING PLAN.xlsx`, whose destinations, waybills, weight and
 * volume are vertically merged cells. The sample names its container only in
 * the file name, so the run uploads a byte copy under its own container number
 * with a ZIP archive comment (own SHA-256, no cell changed). Assertions use
 * counts, row numbers and codes only; no business value is printed. The run
 * owns every row it creates and removes them exactly.
 */
describe('Merged cells across FBA rows (e2e, real PostgreSQL)', () => {
  jest.setTimeout(300_000);

  const repoRoot = resolve(__dirname, '..', '..', '..');
  const sample = join(
    repoRoot,
    'samples',
    'unloading-plans',
    'UETU7421343 UNLOADING PLAN.xlsx',
  );
  const FC_PATTERN = /^(?:CA-)?[A-Z]{3}[0-9]$/u;

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let priorStorageRoot: string | undefined;
  let runId: string;
  let containerNo: string;
  let office: AuthTestUser;
  let importId: string;
  let containerId: string;
  const importIds: string[] = [];
  const containerIds: string[] = [];
  const fulfillmentCenterIds: string[] = [];
  const payContainerIds: string[] = [];

  beforeAll(async () => {
    configureAuthTestEnv();
    runId = randomUUID().replaceAll('-', '').slice(0, 12);
    containerNo = `MRGU${String(parseInt(runId.slice(0, 8), 16) % 10_000_000).padStart(7, '0')}`;
    priorStorageRoot = process.env.STORAGE_ROOT;
    storageRoot = await mkdtemp(join(tmpdir(), `fu04-storage-${runId}-`));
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
  });

  afterAll(async () => {
    if (prisma) {
      if (payContainerIds.length) {
        await prisma.payContainerContainer.deleteMany({
          where: { payContainerId: { in: payContainerIds } },
        });
        await prisma.payContainer.deleteMany({
          where: { id: { in: payContainerIds } },
        });
      }
      if (containerIds.length) {
        const pallets = await prisma.pallet.findMany({
          where: {
            containerDestination: { containerId: { in: containerIds } },
          },
          select: { id: true },
        });
        const palletIds = pallets.map((pallet: { id: string }) => pallet.id);
        await prisma.palletEvent.deleteMany({
          where: {
            OR: [
              { palletId: { in: palletIds } },
              { palletId: null, operatorId: office?.id ?? '' },
            ],
          },
        });
        await prisma.pallet.deleteMany({ where: { id: { in: palletIds } } });
        await prisma.correctionFeedback.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.generatedFile.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.asyncJob.deleteMany({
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
        await prisma.generatedFile.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.asyncJob.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.importFile.deleteMany({
          where: { id: { in: importIds } },
        });
      }
      if (fulfillmentCenterIds.length) {
        await prisma.fulfillmentCenterAuditEvent.deleteMany({
          where: { fulfillmentCenterId: { in: fulfillmentCenterIds } },
        });
        await prisma.fulfillmentCenter.deleteMany({
          where: { id: { in: fulfillmentCenterIds } },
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

  it('imports merged destinations without a blank destination or MISSING_DESTINATION', async () => {
    const copy = join(storageRoot, `${containerNo} UNLOADING PLAN.xlsx`);
    await writeFile(
      copy,
      withArchiveComment(await readFile(sample), `fu04 ${runId}`),
    );
    const uploaded = await request(app.getHttpServer())
      .post('/api/imports')
      .set('Authorization', authHeaderFor(office))
      .attach('file', copy);
    expect(uploaded.status).toBe(201);
    importId = uploaded.body.id as string;
    importIds.push(importId);

    const parsed = await parse(importId).expect(201);
    expect(parsed.body.containers).toHaveLength(1);
    containerId = parsed.body.containers[0].id as string;
    containerIds.push(containerId);
    expect(parsed.body.containers[0].containerNo).toBe(containerNo);

    await expectMergedResult(containerId);

    // Warnings stored on the import carry the merged rows as data.
    const stored = await prisma.importFile.findUniqueOrThrow({
      where: { id: importId },
      select: { rawMetadata: true },
    });
    const importWarnings = stored.rawMetadata.warnings as Array<
      Record<string, unknown>
    >;
    expect(
      importWarnings
        .filter((issue) => issue.code === 'MERGED_CELL_VALUE_SHARED')
        .map((issue) => [
          issue.rowNumber,
          issue.field,
          issue.mergedFirstRow,
          issue.mergedLastRow,
        ]),
    ).toEqual([
      [25, 'volumeCbm', 24, 26],
      [26, 'volumeCbm', 24, 26],
    ]);
    expect(importWarnings.map((issue) => issue.code)).not.toContain(
      'MISSING_DESTINATION',
    );
    expect(importWarnings.map((issue) => issue.code)).not.toContain(
      'ZERO_VOLUME_WITH_CARTONS',
    );
    const mergedCells = stored.rawMetadata.rawMetadata.mergedCells as Array<{
      kind: string;
      field: string;
    }>;
    expect(mergedCells).toHaveLength(9);

    // Line warnings come back through the import detail API too.
    const detail = await request(app.getHttpServer())
      .get(`/api/imports/${importId}`)
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    const apiLines = JSON.stringify(detail.body);
    expect(apiLines).not.toContain('MISSING_DESTINATION');
  });

  it('re-parses an import without pallets to the same merged result', async () => {
    const reparsed = await parse(importId).expect(201);
    containerId = reparsed.body.containers[0].id as string;
    containerIds.push(containerId);
    await expectMergedResult(containerId);
  });

  it('generates the report and labels with the merged destination groups only', async () => {
    await request(app.getHttpServer())
      .post(`/api/containers/${containerId}/generate-report`)
      .set('Authorization', authHeaderFor(office))
      .send({})
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/containers/${containerId}/generate-labels`)
      .set('Authorization', authHeaderFor(office))
      .send({})
      .expect(201);
    const generated = await prisma.generatedFile.findMany({
      where: { containerId, status: 'GENERATED' },
      select: { fileType: true },
    });
    expect(generated.map((file: any) => file.fileType).sort()).toEqual([
      'EXCEL_REPORT',
      'PALLET_LABEL_PDF',
    ]);
    const pallets = await prisma.pallet.findMany({
      where: { containerDestination: { containerId } },
      select: { containerDestination: { select: { destinationCode: true } } },
    });
    expect(pallets.length).toBeGreaterThan(0);
    expect(
      pallets.every((pallet: any) =>
        Boolean(pallet.containerDestination.destinationCode?.trim()),
      ),
    ).toBe(true);
    const labelled = new Set(
      pallets.map((pallet: any) => pallet.containerDestination.destinationCode),
    );
    expect(labelled.size).toBe(9);

    // With pallets the existing re-parse rule still applies.
    const blocked = await parse(importId).expect(409);
    expect(blocked.body.code).toBe('IMPORT_REPARSE_CONTAINER_IN_USE');
  });

  it('lists the covered rows on the POD candidates with SHARED / TOTAL', async () => {
    const anchor = await prisma.containerLine.findFirstOrThrow({
      where: { containerId, lineNo: 24 },
      select: { destinationCode: true },
    });
    expect(anchor.destinationCode).toMatch(FC_PATTERN);
    const existing = await prisma.fulfillmentCenter.findFirst({
      where: { code: anchor.destinationCode },
      select: { id: true },
    });
    const fc =
      existing ??
      (await prisma.fulfillmentCenter.create({
        data: {
          code: anchor.destinationCode,
          address: 'SYNTHETIC FILE-UPLOAD-04',
          postalCode: 'T0T 0T0',
          createdById: office.id,
        },
      }));
    if (!existing) fulfillmentCenterIds.push(fc.id);
    const payContainer = await prisma.payContainer.create({
      data: {
        payContainerNo: `FU04-${runId}`,
        classification: 'OCEAN_CONTAINER',
        status: 'COMPLETED',
        rateAmount: '0.00',
        completedAt: new Date('2026-12-01T18:00:00.000Z'),
        sourceContainers: { create: { containerId, containerNo } },
      },
    });
    payContainerIds.push(payContainer.id);

    const candidates = await request(app.getHttpServer())
      .get(
        `/api/pod-documents/candidates?fulfillmentCenterId=${fc.id}&containerNo=${containerNo}`,
      )
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    const lines = candidates.body.lines as Array<{
      lineNo: number;
      weightKg: string | null;
      warnings: Array<Record<string, unknown>>;
    }>;
    expect(lines.map((line) => line.lineNo)).toEqual([24, 25, 26, 27, 28, 29]);
    const byRow = new Map(lines.map((line) => [line.lineNo, line]));
    expect(byRow.get(24)?.weightKg).not.toBeNull();
    expect(byRow.get(24)?.warnings).toEqual([
      {
        code: 'MERGED_CELL_VALUE_TOTAL',
        field: 'weightKg',
        mergedFirstRow: 24,
        mergedLastRow: 26,
      },
    ]);
    for (const row of [25, 26]) {
      expect(byRow.get(row)?.weightKg).toBeNull();
      expect(byRow.get(row)?.warnings).toEqual([
        {
          code: 'MERGED_CELL_VALUE_SHARED',
          field: 'weightKg',
          mergedFirstRow: 24,
          mergedLastRow: 26,
        },
      ]);
    }
  });

  async function expectMergedResult(id: string): Promise<void> {
    const lines = await prisma.containerLine.findMany({
      where: { containerId: id },
      orderBy: { lineNo: 'asc' },
      select: {
        lineNo: true,
        destinationCode: true,
        volume: true,
        shipmentWarnings: true,
      },
    });
    expect(lines).toHaveLength(31);
    expect(lines.every((line: any) => Boolean(line.destinationCode))).toBe(
      true,
    );
    const fcCounts = new Map<string, number>();
    for (const line of lines) {
      if (FC_PATTERN.test(line.destinationCode)) {
        fcCounts.set(
          line.destinationCode,
          (fcCounts.get(line.destinationCode) ?? 0) + 1,
        );
      }
    }
    expect([...fcCounts.values()].sort((a, b) => a - b)).toEqual([2, 6, 7, 11]);
    const rows = new Map<number, any>(
      lines.map((line: any) => [line.lineNo as number, line]),
    );
    expect(rows.get(25).volume).toBeNull();
    expect(rows.get(26).volume).toBeNull();
    expect(rows.get(24).shipmentWarnings).toEqual([
      {
        code: 'MERGED_CELL_VALUE_TOTAL',
        rowNumber: 24,
        field: 'weightKg',
        mergedFirstRow: 24,
        mergedLastRow: 26,
      },
    ]);
    expect(rows.get(25).shipmentWarnings).toEqual([
      {
        code: 'MERGED_CELL_VALUE_SHARED',
        rowNumber: 25,
        field: 'weightKg',
        mergedFirstRow: 24,
        mergedLastRow: 26,
      },
    ]);

    const destinations = await prisma.containerDestination.findMany({
      where: { containerId: id },
      select: { destinationCode: true, warnings: true, volume: true },
    });
    expect(destinations).toHaveLength(9);
    expect(
      destinations.every((destination: any) =>
        Boolean(destination.destinationCode?.trim()),
      ),
    ).toBe(true);
    expect(
      JSON.stringify(destinations.map((d: any) => d.warnings)),
    ).not.toContain('MISSING_DESTINATION');
    const totalVolume = destinations.reduce(
      (sum: number, destination: any) => sum + Number(destination.volume),
      0,
    );
    expect(totalVolume).toBeCloseTo(73.368, 3);
  }

  function parse(id: string) {
    return request(app.getHttpServer())
      .post(`/api/imports/${id}/parse`)
      .set('Authorization', authHeaderFor(office))
      .send({});
  }

  /** Same workbook bytes with a ZIP archive comment: a new SHA-256, no cell changed. */
  function withArchiveComment(bytes: Buffer, comment: string): Buffer {
    const signature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
    const eocd = bytes.lastIndexOf(signature);
    if (eocd < 0) throw new Error('not a zip archive');
    const existingLength = bytes.readUInt16LE(eocd + 20);
    if (eocd + 22 + existingLength !== bytes.length) {
      throw new Error('unexpected zip trailer');
    }
    const head = Buffer.from(bytes.subarray(0, eocd + 22));
    const text = Buffer.from(comment, 'ascii');
    head.writeUInt16LE(text.length, eocd + 20);
    return Buffer.concat([head, text]);
  }

  async function createOfficeActor(): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'OFFICE' },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `fu04-office-${runId}`;
    const email = `${id}@example.invalid`;
    await prisma.user.create({
      data: {
        id,
        email,
        name: 'OFFICE FU04',
        role: 'OFFICE',
        isActive: true,
        roleAssignments: { create: { id: `${id}-role`, roleId: role.id } },
      },
    });
    return {
      id,
      email,
      name: 'OFFICE FU04',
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
