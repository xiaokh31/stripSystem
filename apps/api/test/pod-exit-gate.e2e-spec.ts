import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import {
  runShipmentFieldsBackfill,
  workerBackfillParsers,
} from './../src/imports/shipment-fields-backfill';
import { WorkerParserService } from './../src/imports/worker-parser.service';
import { ParserProfileWorkerService } from './../src/parser-learning-cases/parser-profile-worker.service';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  authHeaderFor,
  configureAuthTestEnv,
  type AuthTestUser,
} from './auth-test-helpers';

const execFileAsync = promisify(execFile);

/**
 * AMZ-POD-07 exit gate against real PostgreSQL, the real worker parser and
 * renderer, and ten real unloading plans. Each plan is copied with only its
 * container number replaced (per-run `TSGU…`), so every line, destination,
 * FBA ID, Ref#, carton and weight is real input. The Fulfillment Center is the
 * local row with the plans' code or a synthetic row this run creates.
 * Everything the run creates is removed exactly. Assertions compare counts,
 * hashes, codes and snapshots; timings are the only values printed.
 */
describe('AMZ-POD-07 POD exit gate (e2e, real PostgreSQL)', () => {
  jest.setTimeout(900_000);

  const samples = resolve(
    __dirname,
    '..',
    '..',
    '..',
    'samples',
    'unloading-plans',
  );
  // Ten real plans with FBA lines for FC_CODE (file, container number in it).
  const PLANS: Array<[string, string]> = [
    ['TEMU8049804 UNLOADING PLAN.xlsx', 'TEMU8049804'],
    ['DRYU9800413 - Unloading Plan.xlsx', 'DRYU9800413'],
    ['Unloading Plan CAIU4555930.xlsx', 'CAIU4555930'],
    ['Unloading Plan SMCU1012780.xlsx', 'SMCU1012780'],
    ['CSNU7156192 UNLOADING PLAN.xlsx', 'CSNU7156192'],
    ['OOCU8917173 UNLOADING PLAN.xlsx', 'OOCU8917173'],
    ['TXGU8484260 UNLOADING PLAN.xlsx', 'TXGU8484260'],
    ['MATU4645066 unloading plan.xlsx', 'MATU4645066'],
    ['unloading plan SMCU1225466.xlsx', 'SMCU1225466'],
    ['MATU2777886 UNLOADING PLAN.xlsx', 'MATU2777886'],
  ];
  const FC_CODE = 'YYC4';
  const TARGET_LINES = 300;
  const ROLES = [
    'ADMIN',
    'OFFICE',
    'WAREHOUSE_MANAGER',
    'HR_MANAGER',
    'WAREHOUSE',
  ] as const;
  type Role = (typeof ROLES)[number];
  const PYTHON = '/workspace/apps/worker-python/.venv/bin/python3';

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let workDir: string;
  let priorStorageRoot: string | undefined;
  let runId: string;
  const actors = {} as Record<Role, AuthTestUser>;
  const importIds: string[] = [];
  const containers: Array<{ id: string; containerNo: string }> = [];
  const payContainerIds: string[] = [];
  const podIds = new Set<string>();
  const responses: string[] = [];
  const timings: Record<string, number> = {};
  let fcId: string;
  let createdFcId: string | null = null;
  let before: unknown;
  let globalBefore: unknown;

  const server = () => app.getHttpServer();
  const as = (role: Role) => authHeaderFor(actors[role]);
  const key = () => `amzpod07-${runId}-${randomUUID()}`;

  beforeAll(async () => {
    configureAuthTestEnv();
    runId = randomUUID().replaceAll('-', '').slice(0, 10);
    priorStorageRoot = process.env.STORAGE_ROOT;
    storageRoot = await mkdtemp(join(tmpdir(), `amzpod07-storage-${runId}-`));
    workDir = await mkdtemp(join(tmpdir(), `amzpod07-work-${runId}-`));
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

    for (const role of ROLES) actors[role] = await createActor(role);
    globalBefore = await globalSnapshot();

    const existing = await prisma.fulfillmentCenter.findUnique({
      where: { code: FC_CODE },
    });
    if (existing) {
      if (!existing.active) {
        throw new Error(
          'The local Fulfillment Center for the gate is inactive.',
        );
      }
      fcId = existing.id;
    } else {
      const created = await request(server())
        .post('/api/fulfillment-centers')
        .set('Authorization', as('OFFICE'))
        .send({
          code: FC_CODE,
          address: '1 Synthetic Test Way, Testville, AB',
          postalCode: 'T0T 0T0',
        })
        .expect(201);
      fcId = created.body.id;
      createdFcId = created.body.id;
    }
  });

  afterAll(async () => {
    if (prisma) {
      const ids = [...podIds];
      if (ids.length) {
        const revisions = await prisma.podRevision.findMany({
          where: { podDocumentId: { in: ids } },
          select: { id: true, pdfFileId: true, xlsxFileId: true },
        });
        const revisionIds = revisions.map((r: { id: string }) => r.id);
        await prisma.podPrintEvent.deleteMany({
          where: { podDocumentId: { in: ids } },
        });
        await prisma.podAuditEvent.deleteMany({
          where: { podDocumentId: { in: ids } },
        });
        await prisma.podDocument.updateMany({
          where: { id: { in: ids } },
          data: { currentRevisionId: null },
        });
        await prisma.podRevisionLine.deleteMany({
          where: { revisionId: { in: revisionIds } },
        });
        await prisma.podRevisionContainer.deleteMany({
          where: { revisionId: { in: revisionIds } },
        });
        await prisma.podRevision.deleteMany({
          where: { id: { in: revisionIds } },
        });
        await prisma.asyncJob.deleteMany({
          where: { targetId: { in: revisionIds } },
        });
        await prisma.generatedFile.deleteMany({
          where: {
            id: {
              in: revisions
                .flatMap(
                  (r: {
                    pdfFileId: string | null;
                    xlsxFileId: string | null;
                  }) => [r.pdfFileId, r.xlsxFileId],
                )
                .filter(Boolean),
            },
          },
        });
        await prisma.podDocument.deleteMany({ where: { id: { in: ids } } });
      }
      if (payContainerIds.length) {
        await prisma.payContainerContainer.deleteMany({
          where: { payContainerId: { in: payContainerIds } },
        });
        await prisma.payContainer.deleteMany({
          where: { id: { in: payContainerIds } },
        });
      }
      const containerIds = containers.map((c) => c.id);
      if (containerIds.length) {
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
      if (createdFcId) {
        await prisma.fulfillmentCenterAuditEvent.deleteMany({
          where: { fulfillmentCenterId: createdFcId },
        });
        await prisma.fulfillmentCenter.deleteMany({
          where: { id: createdFcId },
        });
      }
      const actorIds = Object.values(actors).map((actor) => actor.id);
      await prisma.userRoleAssignment.deleteMany({
        where: { userId: { in: actorIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: actorIds } } });
    }
    if (app) await app.close();
    if (prisma) await prisma.$disconnect();
    if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
    if (workDir) await rm(workDir, { recursive: true, force: true });
    if (priorStorageRoot === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = priorStorageRoot;
    if (Object.keys(timings).length) {
      // Timings only (milliseconds); never business values.
      console.log(`AMZ_POD_07_TIMINGS ${JSON.stringify(timings)}`);
    }
  });

  // Shared state across the ordered gate below.
  const candidates: any[] = [];
  let pod: any;

  it('uploads and parses ten real plans, backfills a historical container and gives them Unloading Completion', async () => {
    for (const [index, [file, sourceNo]] of PLANS.entries()) {
      const containerNo = `TSGU${String(
        (Number.parseInt(runId.slice(0, 6), 16) * 10 + index) % 10_000_000,
      ).padStart(7, '0')}`;
      const workbook = await deriveWorkbook(
        join(samples, file),
        sourceNo,
        containerNo,
      );
      const uploaded = await request(server())
        .post('/api/imports')
        .set('Authorization', as('OFFICE'))
        .attach('file', workbook);
      expect(uploaded.status).toBe(201);
      importIds.push(uploaded.body.id);
      const parsed = await request(server())
        .post(`/api/imports/${uploaded.body.id}/parse`)
        .set('Authorization', as('OFFICE'))
        .send({})
        .expect(201);
      expect(parsed.body.containers).toHaveLength(1);
      expect(parsed.body.containers[0].containerNo).toBe(containerNo);
      containers.push({ id: parsed.body.containers[0].id, containerNo });
    }

    // Container 0 becomes "historical": imported before AMZ-POD-03, so its
    // shipment fields are empty until the backfill fills them.
    const historical = containers[0].id;
    const persisted = await shipmentFields(historical);
    expect(persisted.filter((l) => l.fbaShipmentId).length).toBeGreaterThan(0);
    await prisma.containerLine.updateMany({
      where: { containerId: historical },
      data: {
        fbaShipmentId: null,
        referenceNo: null,
        weightKg: null,
        shipmentWarnings: null,
      },
    });
    const deps = {
      prisma,
      storageRoot,
      ...workerBackfillParsers(
        app.get(WorkerParserService, { strict: false }),
        app.get(ParserProfileWorkerService, { strict: false }),
      ),
    };
    const applied = await runShipmentFieldsBackfill(deps, {
      apply: true,
      containerIds: [historical],
    });
    expect(applied).toMatchObject({
      containersScanned: 1,
      linesWritten: persisted.length,
      linesSkipped: 0,
    });
    expect(await shipmentFields(historical)).toEqual(persisted);

    for (const container of containers) await markUnloaded(container);
    before = await sideEffectSnapshot();
  });

  it('lists candidates for ten containers within the time budget', async () => {
    const started = Date.now();
    for (const container of containers) {
      const t0 = Date.now();
      const response = await request(server())
        .get('/api/pod-documents/candidates')
        .query({
          fulfillmentCenterId: fcId,
          containerNo: container.containerNo,
        })
        .set('Authorization', as('OFFICE'))
        .expect(200);
      timings[`candidates_${candidates.length + 1}`] = Date.now() - t0;
      responses.push(JSON.stringify(response.body));
      const dbLines = (
        await prisma.containerLine.findMany({
          where: { containerId: container.id },
          orderBy: { lineNo: 'asc' },
        })
      ).filter(
        (line: { destinationCode: string | null }) =>
          (line.destinationCode ?? '').trim().toUpperCase() === FC_CODE,
      );
      expect(response.body.lines.map((l: any) => l.containerLineId)).toEqual(
        dbLines.map((l: { id: string }) => l.id),
      );
      expect(response.body.systemPallets).toBeGreaterThan(0);
      candidates.push(response.body);
    }
    timings.candidates_total = Date.now() - started;
    for (const value of Object.values(timings)) {
      expect(value).toBeLessThan(10_000);
    }
  });

  it(`saves one POD with ten containers and ${TARGET_LINES} lines, then generates it within the time budget`, async () => {
    const withFba = candidates.map((group) =>
      group.lines.filter((l: any) => l.fbaShipmentId),
    );
    const available = withFba.reduce((sum, lines) => sum + lines.length, 0);
    expect(available).toBeGreaterThanOrEqual(TARGET_LINES);
    // Partial selection: an even share per container, the rest from the
    // containers that have more, so every container keeps unticked lines
    // or at least one line, and the POD has exactly TARGET_LINES lines.
    const take = withFba.map((lines) =>
      Math.min(lines.length, Math.floor(TARGET_LINES / withFba.length)),
    );
    let missing = TARGET_LINES - take.reduce((a, b) => a + b, 0);
    for (let i = 0; missing > 0; i = (i + 1) % take.length) {
      if (take[i] < withFba[i].length) {
        take[i] += 1;
        missing -= 1;
      }
    }
    const body = {
      fulfillmentCenterId: fcId,
      isaId: '100000000007',
      appointmentAt: '2026-12-21T16:00:00.000Z',
      deliveryDateText: '',
      idempotencyKey: key(),
      containers: candidates.map((group, index) => ({
        containerId: group.container.id,
        ...(index === 1 ? { palletOverride: 1 } : {}),
        lines: withFba[index].slice(0, take[index]).map((l: any) => ({
          containerLineId: l.containerLineId,
        })),
      })),
    };

    const t0 = Date.now();
    const saved = await request(server())
      .post('/api/pod-documents')
      .set('Authorization', as('OFFICE'))
      .send(body)
      .expect(201);
    timings.save_10_containers_300_lines = Date.now() - t0;
    podIds.add(saved.body.id);
    responses.push(JSON.stringify(saved.body));
    pod = saved.body;
    const revision = pod.currentRevision;
    expect(revision.containers).toHaveLength(10);
    expect(
      revision.containers.reduce(
        (sum: number, c: any) => sum + c.lines.length,
        0,
      ),
    ).toBe(TARGET_LINES);
    const cartons = revision.containers
      .flatMap((c: any) => c.lines)
      .reduce((sum: number, l: any) => sum + l.cartons, 0);
    const pallets = revision.containers.reduce(
      (sum: number, c: any) => sum + c.palletCount,
      0,
    );
    expect(revision.totals).toEqual({ pallets, cartons });
    expect(revision.containers[1]).toMatchObject({
      palletOverride: 1,
      palletCount: 1,
    });

    const t1 = Date.now();
    const generated = await request(server())
      .post(`/api/pod-documents/${pod.id}/revisions/1/generate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    timings.generate_10_containers_300_lines = Date.now() - t1;
    responses.push(JSON.stringify(generated.body));
    expect(generated.body.generationStatus).toBe('GENERATED');

    const t2 = Date.now();
    const detail = await request(server())
      .get(`/api/pod-documents/${pod.id}`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);
    timings.detail = Date.now() - t2;
    responses.push(JSON.stringify(detail.body));
    const t3 = Date.now();
    const list = await request(server())
      .get('/api/pod-documents')
      .query({ containerNo: containers[9].containerNo })
      .set('Authorization', as('OFFICE'))
      .expect(200);
    timings.list_filtered = Date.now() - t3;
    responses.push(JSON.stringify(list.body));
    expect(list.body.items.map((item: any) => item.id)).toEqual([pod.id]);

    expect(timings.save_10_containers_300_lines).toBeLessThan(10_000);
    expect(timings.generate_10_containers_300_lines).toBeLessThan(120_000);
    expect(timings.detail).toBeLessThan(5_000);
    expect(timings.list_filtered).toBeLessThan(5_000);

    // The official PDF: US Letter pages, 35 rows per page, one decodable
    // Code 128 ISA per page, page totals adding up to the revision totals,
    // and English only.
    const pdfPath = join(workDir, 'gate.pdf');
    await writeFile(pdfPath, await download(pod.id, 1, 'pdf', 'OFFICE'));
    const inspected = await inspectPdf(pdfPath);
    const pages = Math.ceil(TARGET_LINES / 35);
    expect(inspected.pageCount).toBe(pages);
    expect(inspected.sizes.every(([w, h]) => w === 612 && h === 792)).toBe(
      true,
    );
    expect(inspected.pageLabels).toEqual(
      Array.from({ length: pages }, (_, i) => `${i + 1} OF ${pages}`),
    );
    expect(inspected.barcodes).toEqual(Array(pages).fill('100000000007'));
    expect(inspected.cjk).toBe(false);
    const xlsx = await download(pod.id, 1, 'xlsx', 'OFFICE');
    expect(xlsx.subarray(0, 2).toString()).toBe('PK');
  });

  it('enforces the five-role matrix on every POD and Warehouse List route', async () => {
    const id = pod.id;
    const c0 = containers[0].containerNo;
    // [method, url, body, roles allowed]
    const writeRoles: Role[] = ['ADMIN', 'OFFICE'];
    const readRoles: Role[] = ['ADMIN', 'OFFICE', 'WAREHOUSE_MANAGER'];
    const routes: Array<[string, string, unknown, Role[], number]> = [
      ['get', '/api/pod-documents', undefined, readRoles, 200],
      ['get', `/api/pod-documents/${id}`, undefined, readRoles, 200],
      [
        'get',
        `/api/pod-documents/${id}/revisions/1`,
        undefined,
        readRoles,
        200,
      ],
      [
        'get',
        `/api/pod-documents/${id}/revisions/1/pdf`,
        undefined,
        readRoles,
        200,
      ],
      [
        'get',
        `/api/pod-documents/${id}/revisions/1/xlsx`,
        undefined,
        readRoles,
        200,
      ],
      [
        'post',
        `/api/pod-documents/${id}/revisions/1/print`,
        {},
        readRoles,
        201,
      ],
      [
        'get',
        `/api/pod-documents/candidates?fulfillmentCenterId=${fcId}&containerNo=${c0}`,
        undefined,
        writeRoles,
        200,
      ],
      // Authorized writers get a validation error, never 2xx, for an empty body.
      ['post', '/api/pod-documents', {}, writeRoles, 400],
      ['post', `/api/pod-documents/${id}/revisions`, {}, writeRoles, 400],
      [
        'post',
        `/api/pod-documents/${id}/revisions/1/generate`,
        {},
        writeRoles,
        201,
      ],
      [
        'post',
        `/api/pod-documents/${id}/void`,
        { reason: '' },
        writeRoles,
        400,
      ],
      ['get', '/api/fulfillment-centers', undefined, readRoles, 200],
      ['get', `/api/fulfillment-centers/${fcId}`, undefined, readRoles, 200],
      ['post', '/api/fulfillment-centers', {}, writeRoles, 400],
    ];
    const results: string[] = [];
    for (const [method, url, body, allowed, okStatus] of routes) {
      const anonymous = await (request(server()) as any)
        [method](url)
        .send(body ?? undefined);
      results.push(`anon ${method} ${url} ${anonymous.status}`);
      expect({ url, status: anonymous.status }).toEqual({ url, status: 401 });
      for (const role of ROLES) {
        const response = await (request(server()) as any)
          [method](url)
          .set('Authorization', as(role))
          .send(body ?? undefined);
        const expected = allowed.includes(role) ? okStatus : 403;
        expect({ role, method, url, status: response.status }).toEqual({
          role,
          method,
          url,
          status: expected,
        });
        if (expected === 403) expect(response.body.code).toBe('FORBIDDEN');
      }
    }
    // Nobody without the permission left a trace.
    expect(
      await prisma.podPrintEvent.count({
        where: {
          podDocumentId: id,
          actorUserId: { in: [actors.HR_MANAGER.id, actors.WAREHOUSE.id] },
        },
      }),
    ).toBe(0);
    expect(
      await prisma.podRevision.count({ where: { podDocumentId: id } }),
    ).toBe(1);
  });

  it('runs the office chain: edit with partial ticks and overrides, reprint, a second POD, then void', async () => {
    const rev1 = pod.currentRevision;
    const rev1Pdf = await download(pod.id, 1, 'pdf', 'OFFICE');
    // Revision 2: drop container 9, untick the last line of container 0,
    // override pallets, cartons, Ref# and weight on one line.
    const groups = rev1.containers.slice(0, 9).map((c: any, index: number) => ({
      containerId: c.containerId,
      ...(index === 0 ? { palletOverride: 2 } : {}),
      lines: (index === 0 ? c.lines.slice(0, -1) : c.lines).map(
        (l: any, lineIndex: number) =>
          index === 2 && lineIndex === 0
            ? {
                containerLineId: l.containerLineId,
                overrideCartons: l.cartons + 3,
                overrideReferenceNo: 'REFTEST7',
                overrideWeightKg: '7.25',
              }
            : { containerLineId: l.containerLineId },
      ),
    }));
    const edited = await request(server())
      .post(`/api/pod-documents/${pod.id}/revisions`)
      .set('Authorization', as('OFFICE'))
      .send({
        fulfillmentCenterId: fcId,
        isaId: '100000000007',
        appointmentAt: '2026-12-21T17:00:00.000Z',
        deliveryDateText: '',
        expectedRevision: 1,
        idempotencyKey: key(),
        containers: groups,
      })
      .expect(201);
    responses.push(JSON.stringify(edited.body));
    const rev2 = edited.body.currentRevision;
    expect(rev2.revisionNo).toBe(2);
    expect(rev2.deliveryDateText).toBe('12/21/2026 11:00 MDT');
    expect(rev2.containers).toHaveLength(9);
    expect(rev2.containers[0].palletCount).toBe(2);
    const editedLine = rev2.containers[2].lines[0];
    expect(editedLine).toMatchObject({
      cartons: editedLine.source.cartons + 3,
      referenceNo: 'REFTEST7',
      weightKg: '7.25',
    });
    await request(server())
      .post(`/api/pod-documents/${pod.id}/revisions/2/generate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);

    // Reprint revision 1: the exact stored bytes, recorded as a print request.
    const reprint = await request(server())
      .post(`/api/pod-documents/${pod.id}/revisions/1/print`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .buffer(true)
      .parse(binaryParser)
      .expect(201);
    expect(sha(reprint.body as Buffer)).toBe(sha(rev1Pdf));
    const rev2Pdf = await download(pod.id, 2, 'pdf', 'OFFICE');
    expect(sha(rev2Pdf)).not.toBe(sha(rev1Pdf));

    // A second POD for container 9 (dropped from revision 2): its pallet
    // default is the full system value again, and no FBA warning remains.
    const c9 = await request(server())
      .get('/api/pod-documents/candidates')
      .query({
        fulfillmentCenterId: fcId,
        containerNo: containers[9].containerNo,
      })
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(c9.body.usedPallets).toBe(0);
    // Container 0 still counts revision 2's override.
    const c0 = await request(server())
      .get('/api/pod-documents/candidates')
      .query({
        fulfillmentCenterId: fcId,
        containerNo: containers[0].containerNo,
      })
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(c0.body.usedPallets).toBe(2);
    const onOther = c0.body.lines.filter((l: any) =>
      l.warnings.some((w: any) => w.code === 'POD_FBA_ON_OTHER_POD'),
    ).length;
    expect(onOther).toBe(rev2.containers[0].lines.length);

    const voided = await request(server())
      .post(`/api/pod-documents/${pod.id}/void`)
      .set('Authorization', as('OFFICE'))
      .send({ reason: 'AMZ-POD-07 exit gate' })
      .expect(201);
    expect(voided.body.status).toBe('VOIDED');
    const released = await request(server())
      .get('/api/pod-documents/candidates')
      .query({
        fulfillmentCenterId: fcId,
        containerNo: containers[0].containerNo,
      })
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(released.body.usedPallets).toBe(0);
    expect(
      released.body.lines.some((l: any) =>
        l.warnings.some((w: any) => w.code === 'POD_FBA_ON_OTHER_POD'),
      ),
    ).toBe(false);
    // Voided: files stay downloadable, but print and edit are refused.
    expect(sha(await download(pod.id, 1, 'pdf', 'OFFICE'))).toBe(sha(rev1Pdf));
    const printVoided = await request(server())
      .post(`/api/pod-documents/${pod.id}/revisions/2/print`)
      .set('Authorization', as('OFFICE'))
      .expect(409);
    expect(printVoided.body.code).toBe('POD_VOIDED');
    const detail = await request(server())
      .get(`/api/pod-documents/${pod.id}`)
      .set('Authorization', as('OFFICE'))
      .expect(200);
    responses.push(JSON.stringify(detail.body));
    expect(detail.body.auditEvents.map((e: any) => e.eventCode)).toEqual(
      expect.arrayContaining(['CREATED', 'REVISED', 'GENERATED', 'VOIDED']),
    );
    expect(detail.body.printEvents.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps downloads inside storage and rejects tampered or swapped files without leaking paths', async () => {
    const revision = await prisma.podRevision.findFirstOrThrow({
      where: { podDocumentId: pod.id, revisionNo: 1 },
      include: { pdfFile: true },
    });
    const original = revision.pdfFile.storagePath;
    try {
      // 1. A stored path outside the storage root is never read.
      await prisma.generatedFile.update({
        where: { id: revision.pdfFile.id },
        data: { storagePath: '/etc/hostname' },
      });
      const outside = await request(server())
        .get(`/api/pod-documents/${pod.id}/revisions/1/pdf`)
        .set('Authorization', as('OFFICE'))
        .expect(500);
      expect(outside.body.code).toBe('POD_FILE_MISSING');
      expect(JSON.stringify(outside.body)).not.toContain('/etc');

      // 2. A relative escape that resolves outside the root.
      await prisma.generatedFile.update({
        where: { id: revision.pdfFile.id },
        data: { storagePath: `${storageRoot}/../../etc/hostname` },
      });
      const escaped = await request(server())
        .get(`/api/pod-documents/${pod.id}/revisions/1/pdf`)
        .set('Authorization', as('OFFICE'))
        .expect(500);
      expect(escaped.body.code).toBe('POD_FILE_MISSING');
    } finally {
      await prisma.generatedFile.update({
        where: { id: revision.pdfFile.id },
        data: { storagePath: original },
      });
    }

    // 3. The stored file replaced by a symlink to another file: the SHA-256
    //    check refuses it. Then the original bytes are served again.
    const parked = `${original}.parked`;
    await rename(original, parked);
    try {
      await symlink('/etc/hostname', original);
      const swapped = await request(server())
        .get(`/api/pod-documents/${pod.id}/revisions/1/pdf`)
        .set('Authorization', as('OFFICE'))
        .expect(500);
      expect(swapped.body.code).toBe('POD_FILE_MISSING');
      expect(JSON.stringify(swapped.body)).not.toContain(storageRoot);
    } finally {
      await rm(original, { force: true });
      await rename(parked, original);
    }
    expect(
      (await download(pod.id, 1, 'pdf', 'OFFICE')).subarray(0, 4).toString(),
    ).toBe('%PDF');

    // 4. Unknown POD or revision ids are 404 with a stable code, not 500.
    const unknownPod = await request(server())
      .get('/api/pod-documents/does-not-exist/revisions/1/pdf')
      .set('Authorization', as('OFFICE'))
      .expect(404);
    expect(unknownPod.body.code).toBe('POD_NOT_FOUND');
    const unknownRevision = await request(server())
      .get(`/api/pod-documents/${pod.id}/revisions/99/pdf`)
      .set('Authorization', as('OFFICE'))
      .expect(404);
    expect(unknownRevision.body.code).toBe('POD_REVISION_NOT_FOUND');

    // 5. No response body of this run carried a storage path.
    for (const body of responses) {
      expect(body).not.toContain(storageRoot);
      expect(body).not.toMatch(/storagePath|storage_path|\/workspace\//);
    }
  });

  it('enforces input length limits and line caps with stable codes', async () => {
    const group = candidates[1];
    const line = group.lines.find((l: any) => l.fbaShipmentId);
    const base = () => ({
      fulfillmentCenterId: fcId,
      isaId: '100000000007',
      appointmentAt: '2026-12-21T16:00:00.000Z',
      deliveryDateText: '',
      idempotencyKey: key(),
      containers: [
        {
          containerId: group.container.id,
          lines: [{ containerLineId: line.containerLineId }],
        },
      ],
    });
    const withLine = (patch: Record<string, unknown>) => {
      const body = base();
      body.containers[0].lines[0] = {
        ...body.containers[0].lines[0],
        ...patch,
      };
      return body;
    };
    const cases: Array<[unknown, number, string]> = [
      [
        withLine({ overrideFbaShipmentId: 'F'.repeat(31) }),
        400,
        'POD_LINE_SHIPMENT_ID_INVALID',
      ],
      [
        withLine({ overrideReferenceNo: 'R'.repeat(31) }),
        400,
        'POD_LINE_REFERENCE_INVALID',
      ],
      [
        withLine({ overrideCartons: 1_000_000 }),
        400,
        'POD_LINE_CARTONS_INVALID',
      ],
      [
        withLine({ overrideWeightKg: '1'.repeat(10) }),
        400,
        'POD_LINE_WEIGHT_INVALID',
      ],
      [{ ...base(), isaId: '1'.repeat(21) }, 400, 'POD_ISA_INVALID'],
      [
        { ...base(), deliveryDateText: 'x'.repeat(41) },
        400,
        'POD_DELIVERY_TEXT_INVALID',
      ],
      [{ ...base(), idempotencyKey: 'k'.repeat(129) }, 400, ''],
      [
        {
          ...base(),
          containers: [
            {
              containerId: group.container.id,
              lines: Array.from({ length: 1001 }, (_, i) => ({
                containerLineId: `amzpod07-fake-${i}`,
              })),
            },
          ],
        },
        400,
        'POD_TOO_MANY_LINES',
      ],
    ];
    for (const [body, status, code] of cases) {
      const response = await request(server())
        .post('/api/pod-documents')
        .set('Authorization', as('OFFICE'))
        .send(body as object);
      expect(response.status).toBe(status);
      if (code) {
        const codes = [
          response.body.code,
          ...((response.body.details?.errors ?? []) as any[]).map(
            (e) => e.code,
          ),
        ];
        expect(codes).toContain(code);
      } else {
        expect(response.body.code).toBeDefined();
      }
      responses.push(JSON.stringify(response.body));
    }
    // Over-long query filters are refused, not executed.
    await request(server())
      .get('/api/pod-documents')
      .query({ fbaShipmentId: 'F'.repeat(101) })
      .set('Authorization', as('OFFICE'))
      .expect(400);
    await request(server())
      .get('/api/pod-documents/candidates')
      .query({ fulfillmentCenterId: fcId, containerNo: 'C'.repeat(101) })
      .set('Authorization', as('OFFICE'))
      .expect(400);
    const longReason = await request(server())
      .post(`/api/pod-documents/${pod.id}/void`)
      .set('Authorization', as('OFFICE'))
      .send({ reason: 'r'.repeat(501) });
    expect(longReason.status).toBe(400);
    // Nothing above created a POD.
    expect(
      await prisma.podDocument.count({
        where: { createdById: actors.OFFICE.id },
      }),
    ).toBe(1);
  });

  it('allocates one POD number for concurrent retries and refuses a reused key with another body', async () => {
    const group = candidates[3];
    const ids = group.lines
      .filter((l: any) => l.fbaShipmentId)
      .slice(0, 2)
      .map((l: any) => ({ containerLineId: l.containerLineId }));
    const body = {
      fulfillmentCenterId: fcId,
      isaId: '100000000008',
      appointmentAt: '2026-12-22T16:00:00.000Z',
      deliveryDateText: '',
      idempotencyKey: key(),
      containers: [{ containerId: group.container.id, lines: ids }],
    };
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(server())
          .post('/api/pod-documents')
          .set('Authorization', as('OFFICE'))
          .send(body),
      ),
    );
    for (const result of results) podIds.add(result.body.id);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.podNumber)).size).toBe(1);
    const created = results[0].body;
    expect(
      await prisma.podRevision.count({ where: { podDocumentId: created.id } }),
    ).toBe(1);

    // A replay of the same key with a changed body is still a replay: it
    // returns the original POD and never stores the changed values.
    const replayed = await request(server())
      .post('/api/pod-documents')
      .set('Authorization', as('OFFICE'))
      .send({ ...body, isaId: '100000000009' })
      .expect(201);
    expect(replayed.body.id).toBe(created.id);
    expect(replayed.body.currentRevision.isaId).toBe('100000000008');
    expect(
      await prisma.podRevision.count({ where: { podDocumentId: created.id } }),
    ).toBe(1);
    // The same key used for another POD's edit is refused.
    const reused = await request(server())
      .post(`/api/pod-documents/${pod.id}/revisions`)
      .set('Authorization', as('OFFICE'))
      .send({ ...body, expectedRevision: 2 })
      .expect(409);
    expect(reused.body.code).toBe('POD_IDEMPOTENCY_KEY_REUSED');

    // Two editors on the same revision: exactly one wins.
    const edit = () =>
      request(server())
        .post(`/api/pod-documents/${created.id}/revisions`)
        .set('Authorization', as('OFFICE'))
        .send({ ...body, expectedRevision: 1, idempotencyKey: key() });
    const edits = await Promise.all([edit(), edit(), edit()]);
    expect(edits.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    for (const loser of edits.filter((r) => r.status === 409)) {
      expect(loser.body.code).toBe('POD_REVISION_CONFLICT');
    }
    await request(server())
      .post(`/api/pod-documents/${created.id}/void`)
      .set('Authorization', as('ADMIN'))
      .send({ reason: 'AMZ-POD-07 exit gate' })
      .expect(201);
  });

  it('leaves container, line, pallet, inventory, scan, loading and wage state unchanged', async () => {
    expect(await sideEffectSnapshot()).toEqual(before);
    expect(await globalSnapshot()).toEqual(globalBefore);
  });

  // ---------- helpers ----------

  async function deriveWorkbook(
    source: string,
    oldNo: string,
    newNo: string,
  ): Promise<string> {
    const output = join(workDir, `${newNo} UNLOADING PLAN.xlsx`);
    await execFileAsync(
      PYTHON,
      [
        '-c',
        [
          'from zipfile import ZIP_DEFLATED, ZipFile',
          'import sys',
          'source, output, old, new = sys.argv[1:]',
          'hits = 0',
          "with ZipFile(source, 'r') as src, ZipFile(output, 'w', ZIP_DEFLATED) as out:",
          '    for info in src.infolist():',
          '        value = src.read(info.filename)',
          "        if info.filename.endswith('.xml'):",
          '            try:',
          "                text = value.decode('utf-8')",
          '            except UnicodeDecodeError:',
          '                out.writestr(info, value)',
          '                continue',
          '            count = text.count(old)',
          '            if count:',
          "                value = text.replace(old, new).encode('utf-8')",
          '                hits += count',
          '        out.writestr(info, value)',
          // Some plans carry the container number only in the file name. The
          // archive comment gives every copy its own SHA-256 without touching
          // any cell; the test then checks the parsed container number.
          "    out.comment = ('amzpod07 ' + new).encode('ascii')",
        ].join('\n'),
        source,
        output,
        oldNo,
        newNo,
      ],
      { timeout: 60_000 },
    );
    return output;
  }

  async function inspectPdf(path: string): Promise<{
    pageCount: number;
    sizes: Array<[number, number]>;
    pageLabels: string[];
    barcodes: string[];
    cjk: boolean;
  }> {
    const script = [
      'import json, re, sys',
      'import pymupdf, zxingcpp',
      'from PIL import Image',
      'doc = pymupdf.open(sys.argv[1])',
      'out = {"pageCount": doc.page_count, "sizes": [], "pageLabels": [], "barcodes": [], "cjk": False}',
      'for page in doc:',
      '    out["sizes"].append([round(page.rect.width), round(page.rect.height)])',
      '    text = page.get_text()',
      '    m = re.search(r"(\\d+)\\s+OF\\s+(\\d+)", text)',
      '    out["pageLabels"].append(f"{m.group(1)} OF {m.group(2)}" if m else "")',
      '    out["cjk"] = out["cjk"] or bool(re.search(r"[\\u3400-\\u9fff]", text))',
      '    pix = page.get_pixmap(dpi=200)',
      '    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)',
      '    found = [r.text for r in zxingcpp.read_barcodes(img) if r.format == zxingcpp.BarcodeFormat.Code128]',
      '    out["barcodes"].append(found[0] if len(found) == 1 else f"found:{len(found)}")',
      'print(json.dumps(out))',
    ].join('\n');
    const { stdout } = await execFileAsync(PYTHON, ['-c', script, path], {
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  }

  async function shipmentFields(containerId: string) {
    const rows = await prisma.containerLine.findMany({
      where: { containerId },
      orderBy: { lineNo: 'asc' },
      select: {
        id: true,
        fbaShipmentId: true,
        referenceNo: true,
        weightKg: true,
        shipmentWarnings: true,
      },
    });
    return rows.map((row: any) => ({
      ...row,
      weightKg: row.weightKg === null ? null : row.weightKg.toString(),
    }));
  }

  async function download(
    podId: string,
    revisionNo: number,
    kind: 'pdf' | 'xlsx',
    role: Role,
  ): Promise<Buffer> {
    const response = await request(server())
      .get(`/api/pod-documents/${podId}/revisions/${revisionNo}/${kind}`)
      .set('Authorization', as(role))
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    return response.body as Buffer;
  }

  async function markUnloaded(container: {
    id: string;
    containerNo: string;
  }): Promise<void> {
    const payContainer = await prisma.payContainer.create({
      data: {
        payContainerNo: `AMZPOD07-${runId}-${container.containerNo}`,
        classification: 'OCEAN_CONTAINER',
        status: 'COMPLETED',
        rateAmount: '0.00',
        completedAt: new Date('2026-12-01T18:00:00.000Z'),
        sourceContainers: {
          create: {
            containerId: container.id,
            containerNo: container.containerNo,
          },
        },
      },
    });
    payContainerIds.push(payContainer.id);
  }

  /** Rows the run owns, compared before and after the whole POD chain. */
  async function sideEffectSnapshot(): Promise<unknown> {
    const ids = containers.map((c) => c.id);
    const destinations = await prisma.containerDestination.findMany({
      where: { containerId: { in: ids } },
      orderBy: { id: 'asc' },
    });
    const pallets = await prisma.pallet.findMany({
      where: {
        containerDestinationId: {
          in: destinations.map((d: { id: string }) => d.id),
        },
      },
      orderBy: { id: 'asc' },
    });
    return plain([
      await prisma.container.findMany({
        where: { id: { in: ids } },
        orderBy: { id: 'asc' },
      }),
      await prisma.containerLine.findMany({
        where: { containerId: { in: ids } },
        orderBy: { id: 'asc' },
      }),
      destinations,
      pallets,
      await prisma.palletEvent.findMany({
        where: { palletId: { in: pallets.map((p: { id: string }) => p.id) } },
        orderBy: { id: 'asc' },
      }),
      await prisma.loadJobLine.count({ where: { containerId: { in: ids } } }),
      await prisma.inventoryAdjustment.count({
        where: { containerId: { in: ids } },
      }),
      await prisma.payContainer.findMany({
        where: { id: { in: payContainerIds } },
        orderBy: { id: 'asc' },
        include: { sourceContainers: true },
      }),
      await prisma.correctionFeedback.count({
        where: { containerId: { in: ids } },
      }),
    ]);
  }

  /** Whole-database counts of state that a POD must never touch. */
  async function globalSnapshot(): Promise<unknown> {
    return plain({
      palletEvents: await prisma.palletEvent.count(),
      pallets: await prisma.pallet.groupBy({
        by: ['status'],
        _count: { _all: true },
        orderBy: { status: 'asc' },
      }),
      loadJobs: await prisma.loadJob.count(),
      loadJobLines: await prisma.loadJobLine.count(),
      inventoryAdjustments: await prisma.inventoryAdjustment.count(),
      payContainersOutsideRun: await prisma.payContainer.count({
        where: { payContainerNo: { not: { startsWith: `AMZPOD07-${runId}` } } },
      }),
      attendanceRows: await prisma.attendanceRow.count(),
    });
  }

  async function createActor(roleCode: Role): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: roleCode },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `amzpod07-${roleCode.toLowerCase()}-${runId}`;
    const email = `${id}@example.invalid`;
    const name = `${roleCode} AMZPOD07`;
    await prisma.user.create({
      data: {
        id,
        email,
        name,
        role: roleCode === 'WAREHOUSE' ? 'WAREHOUSE' : 'OFFICE',
        isActive: true,
        roleAssignments: { create: { id: `${id}-role`, roleId: role.id } },
      },
    });
    return {
      id,
      email,
      name,
      role: roleCode,
      isActive: true,
      roleAssignments: [
        {
          role: {
            code: roleCode,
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

function plain(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
  );
}

function sha(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function binaryParser(
  response: request.Response,
  callback: (error: Error | null, body: Buffer) => void,
): void {
  const stream = response as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  stream.on('end', () => callback(null, Buffer.concat(chunks)));
  stream.on('error', (error: Error) => callback(error, Buffer.alloc(0)));
}
