import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { runConsolidatedMarkerBackfill } from './../src/corrections/consolidated-marker-backfill';
import { WorkerParserService } from './../src/imports/worker-parser.service';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  authHeaderFor,
  configureAuthTestEnv,
  type AuthTestUser,
} from './auth-test-helpers';

/**
 * FILE-UPLOAD-03 against real PostgreSQL, the real worker and real samples:
 * - built-in import: `ZCSU9025988B unloading plan.xlsx` names the container only
 *   in its file name, so it proves the worker receives the original upload name;
 * - parser-profile v2 (multi-sheet) review path with the real
 *   `ECMU6316061B.xls`, then report, labels and POD candidates on its data;
 * - container list filter / detail flag and the dry-run historical check.
 * The run owns every row it creates and removes them exactly. Assertions use
 * counts and flags only; no business value is printed.
 */
describe('Consolidated containers and multi-sheet profiles (e2e, real PostgreSQL)', () => {
  jest.setTimeout(300_000);

  const repoRoot = resolve(__dirname, '..', '..', '..');
  const samples = join(repoRoot, 'samples', 'unloading-plans');
  const builtInSample = join(samples, 'ZCSU9025988B unloading plan.xlsx');
  const plainSample = join(samples, 'TXGU5580229 UNLOADING PLAN.xlsx');
  const multiSheetSample = join(samples, 'ECMU6316061B.xls');
  const mappingFixture = join(
    repoRoot,
    'apps',
    'worker-python',
    'tests',
    'fixtures',
    'parser_profiles',
    'east-west-multi-sheet-v2.json',
  );

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let priorStorageRoot: string | undefined;
  let runId: string;
  let office: AuthTestUser;
  let learningCaseId: string | null = null;
  let familyId: string;
  let profileVersionId: string;
  const importIds: string[] = [];
  const containerIds: string[] = [];
  const fulfillmentCenterIds: string[] = [];
  const payContainerIds: string[] = [];

  beforeAll(async () => {
    configureAuthTestEnv();
    runId = randomUUID().replaceAll('-', '').slice(0, 12);
    priorStorageRoot = process.env.STORAGE_ROOT;
    storageRoot = await mkdtemp(join(tmpdir(), `fu03-storage-${runId}-`));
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
          where: { palletId: { in: palletIds } },
        });
        await prisma.pallet.deleteMany({ where: { id: { in: palletIds } } });
        await prisma.parserProfileReview.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.correctionFeedback.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.generatedFile.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.asyncJob.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.parserProfileAuditEvent.deleteMany({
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
      if (learningCaseId) {
        await prisma.parserProfileAuditEvent.deleteMany({
          where: { learningCaseId },
        });
        await prisma.generatedFile.deleteMany({
          where: { parserLearningCaseId: learningCaseId },
        });
        await prisma.asyncJob.deleteMany({
          where: { parserLearningCaseId: learningCaseId },
        });
        await prisma.parserLearningCase.deleteMany({
          where: { id: learningCaseId },
        });
      }
      if (importIds.length) {
        await prisma.parserProfileReview.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.parserProfileEvidence.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.correctionFeedback.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.parserProfileAuditEvent.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.generatedFile.deleteMany({
          where: { importFileId: { in: importIds } },
        });
        await prisma.importFile.deleteMany({
          where: { id: { in: importIds } },
        });
      }
      if (profileVersionId) {
        await prisma.parserProfileAuditEvent.deleteMany({
          where: { profileVersionId },
        });
        await prisma.parserProfileVersion.deleteMany({
          where: { id: profileVersionId },
        });
      }
      if (familyId) {
        await prisma.parserProfileAuditEvent.deleteMany({
          where: { profileFamilyId: familyId },
        });
        await prisma.parserProfileFamily.deleteMany({
          where: { id: familyId },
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

  it('passes the original upload name to the worker', async () => {
    const worker = app.get(WorkerParserService);
    const spy = jest.spyOn(worker, 'parseFile');
    const uploaded = await upload(builtInSample);
    const parsed = await parse(uploaded.id).expect(201);
    expect(spy).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      'ZCSU9025988B unloading plan.xlsx',
    );
    // The storage path is not the upload name's only carrier: the worker
    // reports the name it was given.
    const storedName = spy.mock.calls[0][0].split('/').pop();
    expect(storedName).not.toBe('');
    spy.mockRestore();

    expect(parsed.body.containers).toHaveLength(1);
    const containerId = parsed.body.containers[0].id as string;
    containerIds.push(containerId);
    const stored = await prisma.container.findUniqueOrThrow({
      where: { id: containerId },
    });
    expect(stored.containerNo).toBe('ZCSU9025988');
    expect(stored.isConsolidated).toBe(true);
    expect(stored.consolidatedSource).toBe('filename');

    const plain = await upload(plainSample);
    const plainParsed = await parse(plain.id).expect(201);
    const plainId = plainParsed.body.containers[0].id as string;
    containerIds.push(plainId);
    const plainStored = await prisma.container.findUniqueOrThrow({
      where: { id: plainId },
    });
    expect(plainStored.containerNo).toBe('TXGU5580229');
    expect(plainStored.isConsolidated).toBe(false);
    expect(plainStored.consolidatedSource).toBeNull();

    // Container list filter and detail.
    const consolidatedList = await request(app.getHttpServer())
      .get('/api/containers?consolidated=true&containerNo=ZCSU9025988')
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(
      consolidatedList.body.items.map((item: any) => [
        item.containerId,
        item.isConsolidated,
      ]),
    ).toEqual([[containerId, true]]);
    const notConsolidated = await request(app.getHttpServer())
      .get('/api/containers?consolidated=false&containerNo=ZCSU9025988')
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(notConsolidated.body.items).toEqual([]);
    const plainList = await request(app.getHttpServer())
      .get('/api/containers?consolidated=false&containerNo=TXGU5580229')
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(plainList.body.items.map((item: any) => item.containerId)).toContain(
      plainId,
    );
    await request(app.getHttpServer())
      .get('/api/containers?consolidated=maybe')
      .set('Authorization', authHeaderFor(office))
      .expect(400);
    const detail = await request(app.getHttpServer())
      .get(`/api/containers/${containerId}`)
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(detail.body).toMatchObject({
      containerNo: 'ZCSU9025988',
      isConsolidated: true,
      consolidatedSource: 'filename',
    });
  });

  it('imports the real two-sheet .xls through an approved v2 profile and feeds report, labels and POD', async () => {
    const mappingDefinition = JSON.parse(
      await readFile(mappingFixture, 'utf8'),
    );
    // 1. No built-in parser or profile knows this layout yet.
    const copied = join(storageRoot, 'ECMU6316061B.xls');
    await copyFile(multiSheetSample, copied);
    const uploaded = await upload(copied);
    const unsupported = await parse(uploaded.id).expect(201);
    expect(unsupported.body.importFile.parseStatus).toBe('ERROR');
    expect(unsupported.body.containers).toEqual([]);

    // 2. Learning case -> inspect -> v2 draft -> preview, through the real API
    // and the real worker. Approval itself (ADR 0004) is unchanged by v2; its
    // outcome is the ACTIVE version created below.
    const learning = await request(app.getHttpServer())
      .post('/api/parser-learning-cases')
      .set('Authorization', authHeaderFor(office))
      .send({ importFileId: uploaded.id })
      .expect(201);
    learningCaseId = learning.body.id as string;
    const inspection = await request(app.getHttpServer())
      .post(`/api/parser-learning-cases/${learningCaseId}/inspect`)
      .set('Authorization', authHeaderFor(office))
      .send({})
      .expect(201);
    expect(
      inspection.body.inspection.sheets.map((sheet: any) => sheet.name),
    ).toEqual(['EAST', 'WEST']);
    expect(
      inspection.body.inspection.issues.map((issue: any) => issue.code),
    ).not.toContain('INSPECTION_COLUMN_LIMIT_EXCEEDED');
    const fingerprintDefinition = {
      profileId: `learning-${learningCaseId}`,
      algorithmVersion: 'workbook-fingerprint-v1',
      workbookType: 'OOXML_XLSX',
      sheet: { name: 'EAST' },
      anchors: [
        { value: 'JOB NO.', required: true, row: 2, column: 1 },
        { value: 'Shipment Id', required: true, row: 2, column: 4 },
        { value: 'PCS', required: true, row: 2, column: 6 },
      ],
      requiredRelativeColumns: [],
      dataStart: { rowOffsetFromHeader: 1 },
    };
    const draft = await request(app.getHttpServer())
      .put(`/api/parser-learning-cases/${learningCaseId}/draft`)
      .set('Authorization', authHeaderFor(office))
      .send({
        expectedRevision: 0,
        mappingDefinition: {
          ...mappingDefinition,
          profileVersion: `learning-${learningCaseId}`,
        },
        fingerprintDefinition,
      })
      .expect(200);
    // READY_FOR_REPLAY additionally needs the linked completed container
    // (completion/approval half of ADR 0004); a complete draft is MAPPING.
    expect(draft.body).toMatchObject({ draftRevision: 1, status: 'MAPPING' });
    expect(draft.body.draftDefinition).toMatchObject({
      mappingSchemaVersion: 'parser-profile-mapping-v2',
    });
    const preview = await request(app.getHttpServer())
      .post(`/api/parser-learning-cases/${learningCaseId}/preview`)
      .set('Authorization', authHeaderFor(office))
      .send({ revision: 1 })
      .expect(201);
    expect(preview.body).toMatchObject({
      totalRows: 183,
      pinned: { mappingSchemaVersion: 'parser-profile-mapping-v2' },
    });
    const previewCodes = JSON.stringify(preview.body);
    expect(previewCodes).toContain('SUMMARY_ROW_TOTAL_MISMATCH');

    // 3. The approved v2 version now matches the same import on reparse.
    familyId = `fu03-family-${runId}`;
    profileVersionId = `fu03-version-${runId}`;
    await prisma.parserProfileFamily.create({
      data: {
        id: familyId,
        stableName: `fu03-east-west-${runId}`,
        customerLabel: 'FILE-UPLOAD-03 e2e',
        createdById: office.id,
      },
    });
    await prisma.parserProfileVersion.create({
      data: {
        id: profileVersionId,
        familyId,
        version: 1,
        lifecycle: 'ACTIVE',
        trustState: 'REVIEW_REQUIRED',
        mappingDefinition: {
          ...mappingDefinition,
          profileVersion: profileVersionId,
        },
        fingerprintDefinition: {
          profileId: profileVersionId,
          algorithmVersion: 'workbook-fingerprint-v1',
          workbookType: 'OOXML_XLSX',
          sheet: { name: 'EAST' },
          anchors: [
            { value: 'JOB NO.', required: true, row: 2, column: 1 },
            { value: 'Shipment Id', required: true, row: 2, column: 4 },
            { value: 'PCS', required: true, row: 2, column: 6 },
          ],
          requiredRelativeColumns: [],
          dataStart: { rowOffsetFromHeader: 1 },
        },
        matcherVersion: 'workbook-fingerprint-v1',
        mappingVersion: 'parser-profile-mapping-v2',
        createdById: office.id,
        approvedById: office.id,
        approvedAt: new Date(),
        approvalReason: 'FILE-UPLOAD-03 e2e fixture',
      },
    });

    const parsed = await parse(uploaded.id).expect(201);
    expect(parsed.body.importFile.parseStatus).toBe('REVIEW_REQUIRED');
    expect(parsed.body.containers).toEqual([]);

    const review = await request(app.getHttpServer())
      .get(`/api/imports/${uploaded.id}/profile-review`)
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(review.body.canonicalResult).toMatchObject({
      containerNo: 'ECMU6316061',
      consolidated: true,
      consolidatedSource: 'filename',
    });
    expect(review.body.canonicalResult.lines).toHaveLength(183);
    const stagedRow = await prisma.parserProfileReview.findUniqueOrThrow({
      where: { importFileId: uploaded.id },
    });
    expect(stagedRow.mappingVersion).toBe('parser-profile-mapping-v2');
    expect(stagedRow.stagedResult.rawMetadata.sourceSheets).toEqual([
      'EAST',
      'WEST',
    ]);
    expect(
      stagedRow.stagedResult.rawMetadata.summaryRows.map(
        (item: any) => item.matched,
      ),
    ).toEqual([false, false]);
    const revision = review.body.revision as number;

    const accepted = await request(app.getHttpServer())
      .post(`/api/imports/${uploaded.id}/profile-review/accept`)
      .set('Authorization', authHeaderFor(office))
      .send({ expectedRevision: revision, reason: null })
      .expect(201);
    const containerId = accepted.body.acceptedContainer.id as string;
    containerIds.push(containerId);
    const container = await prisma.container.findUniqueOrThrow({
      where: { id: containerId },
      include: { destinations: true },
    });
    expect(container.containerNo).toBe('ECMU6316061');
    expect(container.isConsolidated).toBe(true);
    expect(container.consolidatedSource).toBe('filename');
    expect(container.parserSourceKind).toBe('PROFILE');
    expect(await prisma.containerLine.count({ where: { containerId } })).toBe(
      183,
    );
    expect(container.destinations.length).toBeGreaterThan(0);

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

    // POD candidates for one Fulfillment Center code of this container. The
    // local database has no Warehouse List, so the run owns a synthetic row.
    const fcLine = await prisma.containerLine.findFirst({
      where: { containerId, fbaShipmentId: { not: null } },
      select: { destinationCode: true },
    });
    expect(fcLine?.destinationCode).toBeTruthy();
    const fc = await prisma.fulfillmentCenter.create({
      data: {
        code: fcLine.destinationCode,
        address: 'SYNTHETIC FILE-UPLOAD-03',
        postalCode: 'T0T 0T0',
        createdById: office.id,
      },
    });
    fulfillmentCenterIds.push(fc.id);
    const candidatesUrl = `/api/pod-documents/candidates?fulfillmentCenterId=${fc.id}&containerNo=ECMU6316061`;
    // The container's FC lines are found; POD still requires unloading completion.
    const notUnloaded = await request(app.getHttpServer())
      .get(candidatesUrl)
      .set('Authorization', authHeaderFor(office))
      .expect(422);
    expect(notUnloaded.body.code).toBe('POD_CONTAINER_NOT_UNLOADED');
    const payContainer = await prisma.payContainer.create({
      data: {
        payContainerNo: `FU03-${runId}`,
        classification: 'OCEAN_CONTAINER',
        status: 'COMPLETED',
        rateAmount: '0.00',
        completedAt: new Date('2026-12-01T18:00:00.000Z'),
        sourceContainers: {
          create: { containerId, containerNo: 'ECMU6316061' },
        },
      },
    });
    payContainerIds.push(payContainer.id);
    const candidates = await request(app.getHttpServer())
      .get(candidatesUrl)
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(candidates.body.container).toEqual({
      id: containerId,
      containerNo: 'ECMU6316061',
    });
    const fcLineCount = await prisma.containerLine.count({
      where: { containerId, destinationCode: fcLine.destinationCode },
    });
    expect(candidates.body.lines).toHaveLength(fcLineCount);
  });

  it('lists legacy B container numbers read-only by default and marks them only on apply', async () => {
    const legacy = await prisma.container.create({
      data: {
        // SYNTHETIC legacy row: number kept with its B, as before the rule.
        containerNo: `TSTU${runId.replace(/\D/gu, '').padEnd(7, '0').slice(0, 7)}B`,
        sourceFormat: 'UNKNOWN',
      },
    });
    containerIds.push(legacy.id);
    const scope = { containerIds: [legacy.id, ...containerIds] };

    const dryRun = await runConsolidatedMarkerBackfill(prisma, {
      apply: false,
      ...scope,
    });
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      containersWithMarker: 1,
      alreadyMarked: 0,
      pending: 1,
      written: 0,
      containerNos: [legacy.containerNo],
    });
    const unchanged = await prisma.container.findUniqueOrThrow({
      where: { id: legacy.id },
    });
    expect(unchanged.isConsolidated).toBe(false);
    expect(unchanged.updatedAt.toISOString()).toBe(
      legacy.updatedAt.toISOString(),
    );

    const applied = await runConsolidatedMarkerBackfill(prisma, {
      apply: true,
      ...scope,
    });
    expect(applied).toMatchObject({ mode: 'apply', written: 1, pending: 0 });
    const marked = await prisma.container.findUniqueOrThrow({
      where: { id: legacy.id },
    });
    expect(marked).toMatchObject({
      containerNo: legacy.containerNo,
      isConsolidated: true,
      consolidatedSource: 'legacy_container_no',
    });
    const again = await runConsolidatedMarkerBackfill(prisma, {
      apply: true,
      ...scope,
    });
    expect(again).toMatchObject({ written: 0, alreadyMarked: 1, pending: 0 });
  });

  async function upload(path: string): Promise<{ id: string }> {
    const uploaded = await request(app.getHttpServer())
      .post('/api/imports')
      .set('Authorization', authHeaderFor(office))
      .attach('file', path);
    expect(uploaded.status).toBe(201);
    importIds.push(uploaded.body.id);
    return uploaded.body;
  }

  function parse(id: string) {
    return request(app.getHttpServer())
      .post(`/api/imports/${id}/parse`)
      .set('Authorization', authHeaderFor(office))
      .send({});
  }

  async function createOfficeActor(): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'OFFICE' },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `fu03-office-${runId}`;
    const email = `${id}@example.invalid`;
    await prisma.user.create({
      data: {
        id,
        email,
        name: 'OFFICE FU03',
        role: 'OFFICE',
        isActive: true,
        roleAssignments: { create: { id: `${id}-role`, roleId: role.id } },
      },
    });
    return {
      id,
      email,
      name: 'OFFICE FU03',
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
