import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { PodRendererService } from './../src/pod-documents/pod-renderer.service';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  authHeaderFor,
  configureAuthTestEnv,
  type AuthTestUser,
} from './auth-test-helpers';

/**
 * AMZ-POD-05 POD document API against real PostgreSQL, the real worker
 * renderer and two real unloading plans. Containers, Fulfillment Center and
 * users are owned by this run and removed exactly; assertions compare counts,
 * hashes and database equality and never print business values.
 */
describe('POD documents, revisions and generation (e2e, real PostgreSQL)', () => {
  jest.setTimeout(300_000);

  const samples = resolve(
    __dirname,
    '..',
    '..',
    '..',
    'samples',
    'unloading-plans',
  );
  // Both real plans have Fulfillment Center lines for FC_CODE with FBA IDs.
  const fixtures = {
    a: join(samples, 'TEMU7148593 UNLOADING PLAN.xlsx'),
    b: join(samples, 'TXGU8484260 UNLOADING PLAN.xlsx'),
  };
  const FC_CODE = 'YEG2';

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let priorStorageRoot: string | undefined;
  let runId: string;
  const actors: Record<string, AuthTestUser> = {};
  const importIds: string[] = [];
  const containerIds: Record<'a' | 'b', string> = { a: '', b: '' };
  const containerNos: Record<'a' | 'b', string> = { a: '', b: '' };
  const payContainerIds: string[] = [];
  let fcId: string;
  let createdFcId: string | null = null;
  let otherFcId: string;
  const podIds = new Set<string>();
  let before: unknown;

  const server = () => app.getHttpServer();
  const as = (role: string) => authHeaderFor(actors[role]);
  const key = () => `amzpod05-${runId}-${randomUUID()}`;

  beforeAll(async () => {
    configureAuthTestEnv();
    runId = randomUUID().replaceAll('-', '').slice(0, 10);
    priorStorageRoot = process.env.STORAGE_ROOT;
    storageRoot = await mkdtemp(join(tmpdir(), `amzpod05-storage-${runId}-`));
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

    for (const role of [
      'OFFICE',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE',
      'HR_MANAGER',
    ]) {
      actors[role] = await createActor(role);
    }

    for (const name of ['a', 'b'] as const) {
      const uploaded = await request(server())
        .post('/api/imports')
        .set('Authorization', as('OFFICE'))
        .attach('file', fixtures[name]);
      expect(uploaded.status).toBe(201);
      importIds.push(uploaded.body.id);
      const parsed = await request(server())
        .post(`/api/imports/${uploaded.body.id}/parse`)
        .set('Authorization', as('OFFICE'))
        .send({})
        .expect(201);
      expect(parsed.body.containers).toHaveLength(1);
      containerIds[name] = parsed.body.containers[0].id;
      containerNos[name] = parsed.body.containers[0].containerNo;
    }

    const existing = await prisma.fulfillmentCenter.findUnique({
      where: { code: FC_CODE },
    });
    if (existing) {
      fcId = existing.id;
      if (!existing.active) {
        throw new Error(
          'The local Fulfillment Center for the test is inactive.',
        );
      }
    } else {
      const created = await prisma.fulfillmentCenter.create({
        data: {
          code: FC_CODE,
          address: '1 Synthetic Test Way, Testville, AB',
          postalCode: 'T0T 0T0',
          createdById: actors.OFFICE.id,
        },
      });
      fcId = created.id;
      createdFcId = created.id;
    }
    const other = await prisma.fulfillmentCenter.create({
      data: {
        code: `Q${runId.toUpperCase().slice(0, 8)}`,
        address: '2 Synthetic Test Way, Testville, AB',
        postalCode: 'T0T 0T0',
        createdById: actors.OFFICE.id,
      },
    });
    otherFcId = other.id;

    // Container a has Unloading Completion; b is completed later in a test.
    await markUnloaded('a');
    before = await sideEffectSnapshot();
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
      const containers = Object.values(containerIds).filter(Boolean);
      if (payContainerIds.length) {
        await prisma.payContainerContainer.deleteMany({
          where: { payContainerId: { in: payContainerIds } },
        });
        await prisma.payContainer.deleteMany({
          where: { id: { in: payContainerIds } },
        });
      }
      if (containers.length) {
        await prisma.correctionFeedback.deleteMany({
          where: { containerId: { in: containers } },
        });
        await prisma.generatedFile.deleteMany({
          where: { containerId: { in: containers } },
        });
        await prisma.asyncJob.deleteMany({
          where: { containerId: { in: containers } },
        });
        await prisma.containerLine.deleteMany({
          where: { containerId: { in: containers } },
        });
        await prisma.containerDestination.deleteMany({
          where: { containerId: { in: containers } },
        });
        await prisma.container.deleteMany({
          where: { id: { in: containers } },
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
      const fcIds = [otherFcId, createdFcId].filter(Boolean);
      if (fcIds.length) {
        await prisma.fulfillmentCenterAuditEvent.deleteMany({
          where: { fulfillmentCenterId: { in: fcIds } },
        });
        await prisma.fulfillmentCenter.deleteMany({
          where: { id: { in: fcIds } },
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
    if (priorStorageRoot === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = priorStorageRoot;
  });

  // Shared state across the ordered flow below.
  let pod1: any;
  let pod2: any;
  let linesA: any[] = [];
  let linesB: any[] = [];
  let systemPalletsA = 0;

  it('enforces RBAC for candidates, save, read, print and void', async () => {
    const candidatesUrl = `/api/pod-documents/candidates?fulfillmentCenterId=${fcId}&containerNo=${encodeURIComponent(containerNos.a)}`;
    await request(server()).get(candidatesUrl).expect(401);
    for (const role of ['WAREHOUSE_MANAGER', 'WAREHOUSE', 'HR_MANAGER']) {
      const denied = await request(server())
        .get(candidatesUrl)
        .set('Authorization', as(role))
        .expect(403);
      expect(denied.body.code).toBe('FORBIDDEN');
      await request(server())
        .post('/api/pod-documents')
        .set('Authorization', as(role))
        .send({})
        .expect(403);
    }
    await request(server())
      .get('/api/pod-documents')
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);
    for (const role of ['WAREHOUSE', 'HR_MANAGER']) {
      await request(server())
        .get('/api/pod-documents')
        .set('Authorization', as(role))
        .expect(403);
    }
    expect(
      await prisma.podDocument.count({
        where: {
          createdById: {
            in: [
              actors.WAREHOUSE_MANAGER.id,
              actors.WAREHOUSE.id,
              actors.HR_MANAGER.id,
            ],
          },
        },
      }),
    ).toBe(0);
  });

  it('rejects candidates for an unknown, unmatched or not-unloaded container', async () => {
    const candidates = (fc: string, containerNo: string) =>
      request(server())
        .get('/api/pod-documents/candidates')
        .query({ fulfillmentCenterId: fc, containerNo })
        .set('Authorization', as('OFFICE'));

    const missing = await candidates(fcId, `ZZZU${runId.slice(0, 7)}`).expect(
      404,
    );
    expect(missing.body.code).toBe('POD_CONTAINER_NOT_FOUND');
    const noLines = await candidates(otherFcId, containerNos.a).expect(422);
    expect(noLines.body.code).toBe('POD_CONTAINER_NO_LINES_FOR_FC');
    const notUnloaded = await candidates(fcId, containerNos.b).expect(422);
    expect(notUnloaded.body.code).toBe('POD_CONTAINER_NOT_UNLOADED');
    const unknownFc = await candidates('missing-fc', containerNos.a).expect(
      404,
    );
    expect(unknownFc.body.code).toBe('POD_FC_NOT_FOUND');
  });

  it('lists exactly the container lines of the Fulfillment Center with source fields and the pallet default', async () => {
    await markUnloaded('b');
    // Baseline after the test's own Unloading Completion setup.
    before = await sideEffectSnapshot();
    for (const name of ['a', 'b'] as const) {
      const response = await request(server())
        .get('/api/pod-documents/candidates')
        .query({
          fulfillmentCenterId: fcId,
          containerNo: ` ${containerNos[name].toLowerCase()} `,
        })
        .set('Authorization', as('OFFICE'))
        .expect(200);
      const dbLines = (
        await prisma.containerLine.findMany({
          where: { containerId: containerIds[name] },
          orderBy: { lineNo: 'asc' },
        })
      ).filter(
        (line: { destinationCode: string | null }) =>
          (line.destinationCode ?? '').trim().toUpperCase() === FC_CODE,
      );
      expect(dbLines.length).toBeGreaterThan(1);
      expect(response.body.container).toEqual({
        id: containerIds[name],
        containerNo: containerNos[name],
      });
      expect(
        response.body.lines.map((line: any) => ({
          id: line.containerLineId,
          fba: line.fbaShipmentId,
          ref: line.referenceNo,
          cartons: line.cartons,
          weight: line.weightKg,
        })),
      ).toEqual(
        dbLines.map((line: any) => ({
          id: line.id,
          fba: line.fbaShipmentId,
          ref: line.referenceNo,
          cartons: line.cartons,
          weight: line.weightKg === null ? null : line.weightKg.toString(),
        })),
      );
      const destinations = await prisma.containerDestination.findMany({
        where: { containerId: containerIds[name] },
      });
      const system = destinations
        .filter(
          (d: { destinationCode: string }) =>
            d.destinationCode.trim().toUpperCase() === FC_CODE,
        )
        .reduce(
          (sum: number, d: { finalPallets: number }) => sum + d.finalPallets,
          0,
        );
      expect(system).toBeGreaterThan(0);
      expect(response.body).toMatchObject({
        systemPallets: system,
        usedPallets: 0,
        defaultPallets: system,
      });
      if (name === 'a') {
        linesA = response.body.lines;
        systemPalletsA = system;
      } else {
        linesB = response.body.lines;
      }
    }
  });

  it('validates the save request with stable codes', async () => {
    const base = savePayload({
      a: {
        lines: linesA
          .slice(0, 1)
          .map((l) => ({ containerLineId: l.containerLineId })),
      },
    });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...base, isaId: '12A' }, 'POD_ISA_INVALID'],
      [{ ...base, isaId: '1'.repeat(21) }, 'POD_ISA_INVALID'],
      [
        { ...base, deliveryDateText: 'x'.repeat(41) },
        'POD_DELIVERY_TEXT_INVALID',
      ],
      [{ ...base, appointmentAt: 'not-a-date' }, 'POD_APPOINTMENT_INVALID'],
      [{ ...base, containers: [] }, 'POD_CONTAINERS_REQUIRED'],
      [withLine(base, { overrideCartons: -1 }), 'POD_LINE_CARTONS_INVALID'],
      [withLine(base, { overrideCartons: 1.5 }), 'POD_LINE_CARTONS_INVALID'],
      [withLine(base, { overrideWeightKg: '-2' }), 'POD_LINE_WEIGHT_INVALID'],
      [
        withLine(base, { overrideFbaShipmentId: '   ' }),
        'POD_LINE_SHIPMENT_ID_REQUIRED',
      ],
      [withContainer(base, { palletOverride: -1 }), 'POD_PALLET_COUNT_INVALID'],
      [
        withContainer(base, {
          lines: [{ containerLineId: linesB[0].containerLineId }],
        }),
        'POD_LINE_NOT_IN_CONTAINER_FC',
      ],
      [
        {
          ...base,
          containers: [
            (base.containers as any[])[0],
            (base.containers as any[])[0],
          ],
        },
        'POD_CONTAINER_ALREADY_ADDED',
      ],
      [withContainer(base, { lines: [] }), 'POD_CONTAINER_NO_SELECTED_LINES'],
      [
        { ...base, fulfillmentCenterId: otherFcId },
        'POD_CONTAINER_NO_LINES_FOR_FC',
      ],
    ];
    for (const [body, code] of cases) {
      const response = await request(server())
        .post('/api/pod-documents')
        .set('Authorization', as('OFFICE'))
        .send(body);
      expect({ status: response.status, code: response.body.code }).toEqual({
        status:
          response.status >= 400 && response.status < 500
            ? response.status
            : 400,
        code,
      });
    }
    // Client totals are not accepted at all.
    const withTotals = await request(server())
      .post('/api/pod-documents')
      .set('Authorization', as('OFFICE'))
      .send({ ...base, totals: { pallets: 99, cartons: 99 } })
      .expect(400);
    expect(withTotals.body.code).toBeDefined();
    expect(
      await prisma.podDocument.count({
        where: { createdById: actors.OFFICE.id },
      }),
    ).toBe(0);
  });

  it('saves a partial selection idempotently, with backend totals, overrides and the default printed time', async () => {
    const selectedA = linesA.slice(0, linesA.length - 1);
    const overrideLine = selectedA[0];
    const idempotencyKey = key();
    const body = {
      ...savePayload({
        a: {
          palletOverride: 1,
          lines: selectedA.map((l, index) =>
            index === 0
              ? {
                  containerLineId: l.containerLineId,
                  overrideCartons: (l.cartons ?? 0) + 5,
                  overrideReferenceNo: 'REFTEST1',
                  overrideWeightKg: '12.5',
                }
              : { containerLineId: l.containerLineId },
          ),
        },
        b: {
          lines: linesB.map((l) => ({ containerLineId: l.containerLineId })),
        },
      }),
      idempotencyKey,
    };
    const first = await request(server())
      .post('/api/pod-documents')
      .set('Authorization', as('OFFICE'))
      .send(body)
      .expect(201);
    podIds.add(first.body.id);
    const retry = await request(server())
      .post('/api/pod-documents')
      .set('Authorization', as('OFFICE'))
      .send(body)
      .expect(201);
    expect(retry.body.id).toBe(first.body.id);
    expect(retry.body.podNumber).toBe(first.body.podNumber);
    expect(retry.body.currentRevision.id).toBe(first.body.currentRevision.id);
    expect(
      await prisma.podRevision.count({
        where: { podDocumentId: first.body.id },
      }),
    ).toBe(1);

    pod1 = first.body;
    expect(pod1.podNumber).toMatch(/^POD-\d{6,}$/);
    expect(pod1.status).toBe('ACTIVE');
    expect(pod1.fulfillmentCenter).toMatchObject({ id: fcId, code: FC_CODE });
    const revision = pod1.currentRevision;
    expect(revision.revisionNo).toBe(1);
    expect(revision.deliveryDateText).toBe('12/15/2026 10:30 MDT');
    expect(revision.deliveryDateTextIsDefault).toBe(true);
    expect(revision.appointmentAt).toBe('2026-12-15T16:30:00.000Z');
    expect(revision.isaId).toBe('12345678901');
    expect(revision.generationStatus).toBe('QUEUED');
    expect(revision.containers.map((c: any) => c.containerId)).toEqual([
      containerIds.a,
      containerIds.b,
    ]);
    const [groupA, groupB] = revision.containers;
    expect(groupA).toMatchObject({
      systemPallets: systemPalletsA,
      usedPallets: 0,
      defaultPallets: systemPalletsA,
      palletOverride: 1,
      palletCount: 1,
    });
    expect(groupA.lines).toHaveLength(selectedA.length);
    expect(groupA.lines[0]).toMatchObject({
      containerLineId: overrideLine.containerLineId,
      source: {
        fbaShipmentId: overrideLine.fbaShipmentId,
        referenceNo: overrideLine.referenceNo,
        cartons: overrideLine.cartons,
        weightKg: overrideLine.weightKg,
      },
      override: {
        cartons: (overrideLine.cartons ?? 0) + 5,
        referenceNo: 'REFTEST1',
        weightKg: '12.5',
      },
      cartons: (overrideLine.cartons ?? 0) + 5,
      referenceNo: 'REFTEST1',
      weightKg: '12.5',
    });
    const cartons =
      selectedA.reduce((sum, l) => sum + (l.cartons ?? 0), 0) +
      5 +
      linesB.reduce((sum, l) => sum + (l.cartons ?? 0), 0);
    expect(revision.totals).toEqual({
      pallets: 1 + groupB.palletCount,
      cartons,
    });
    expect(groupB.palletOverride).toBeNull();
    expect(groupB.palletCount).toBe(groupB.defaultPallets);
    expect(revision.fulfillmentCenterSnapshot.code).toBe(FC_CODE);
    expect(JSON.stringify(first.body)).not.toContain(storageRoot);

    // Source data is never written back.
    const line = await prisma.containerLine.findUniqueOrThrow({
      where: { id: overrideLine.containerLineId },
    });
    expect(line.cartons).toBe(overrideLine.cartons);
    expect(line.referenceNo).toBe(overrideLine.referenceNo);
  });

  it('generates the PDF and the Excel, downloads exact bytes and audits the Excel download', async () => {
    const generated = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions/1/generate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    expect(generated.body.generationStatus).toBe('GENERATED');
    expect(generated.body.generationErrorCode).toBeNull();
    expect(generated.body.files.map((f: any) => f.kind).sort()).toEqual([
      'PDF',
      'XLSX',
    ]);
    expect(JSON.stringify(generated.body)).not.toContain(storageRoot);
    for (const file of generated.body.files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.sizeBytes).toBeGreaterThan(1000);
    }

    const pdf = await download(pod1.id, 1, 'pdf', 'WAREHOUSE_MANAGER');
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(sha(pdf)).toBe(
      generated.body.files.find((f: any) => f.kind === 'PDF').sha256,
    );
    const xlsx = await download(pod1.id, 1, 'xlsx', 'OFFICE');
    expect(xlsx.subarray(0, 2).toString()).toBe('PK');
    expect(sha(xlsx)).toBe(
      generated.body.files.find((f: any) => f.kind === 'XLSX').sha256,
    );
    const detail = await request(server())
      .get(`/api/pod-documents/${pod1.id}`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);
    expect(detail.body.auditEvents.map((e: any) => e.eventCode)).toEqual(
      expect.arrayContaining(['CREATED', 'GENERATED', 'XLSX_DOWNLOADED']),
    );
    pod1 = detail.body;
  });

  it('decrements the pallet default and warns about FBA IDs on another POD', async () => {
    const response = await request(server())
      .get('/api/pod-documents/candidates')
      .query({ fulfillmentCenterId: fcId, containerNo: containerNos.a })
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(response.body).toMatchObject({
      systemPallets: systemPalletsA,
      usedPallets: 1,
      defaultPallets: Math.max(0, systemPalletsA - 1),
    });
    const onPod1 = new Set(
      pod1.currentRevision.containers[0].lines.map(
        (l: any) => l.containerLineId,
      ),
    );
    for (const line of response.body.lines) {
      const other = line.warnings.find(
        (w: any) => w.code === 'POD_FBA_ON_OTHER_POD',
      );
      if (onPod1.has(line.containerLineId)) {
        expect(other).toMatchObject({ podNumbers: [pod1.podNumber] });
      } else {
        expect(other).toBeUndefined();
      }
    }

    const saved = await request(server())
      .post('/api/pod-documents')
      .set('Authorization', as('OFFICE'))
      .send({
        ...savePayload({
          a: { lines: [{ containerLineId: linesA[0].containerLineId }] },
        }),
        idempotencyKey: key(),
      })
      .expect(201);
    podIds.add(saved.body.id);
    pod2 = saved.body;
    expect(pod2.podNumber).not.toBe(pod1.podNumber);
    const group = pod2.currentRevision.containers[0];
    expect(group).toMatchObject({
      usedPallets: 1,
      defaultPallets: Math.max(0, systemPalletsA - 1),
      palletCount: Math.max(0, systemPalletsA - 1),
    });
    expect(pod2.currentRevision.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'POD_FBA_ON_OTHER_POD',
          containerLineId: linesA[0].containerLineId,
          podNumbers: [pod1.podNumber],
        }),
      ]),
    );
  });

  it('creates a new revision on edit, rejects a stale expectedRevision and serializes concurrent edits', async () => {
    const editBody = (expectedRevision: number) => ({
      ...savePayload({
        a: {
          lines: linesA
            .slice(0, 2)
            .map((l) => ({ containerLineId: l.containerLineId })),
        },
      }),
      deliveryDateText: 'DEC 15 MORNING',
      expectedRevision,
      idempotencyKey: key(),
    });
    const edited = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions`)
      .set('Authorization', as('OFFICE'))
      .send(editBody(1))
      .expect(201);
    expect(edited.body.currentRevision.revisionNo).toBe(2);
    expect(edited.body.currentRevision.deliveryDateText).toBe('DEC 15 MORNING');
    expect(edited.body.currentRevision.deliveryDateTextIsDefault).toBe(false);
    expect(edited.body.podNumber).toBe(pod1.podNumber);

    const stale = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions`)
      .set('Authorization', as('OFFICE'))
      .send(editBody(1))
      .expect(409);
    expect(stale.body.code).toBe('POD_REVISION_CONFLICT');

    const results = await Promise.all([
      request(server())
        .post(`/api/pod-documents/${pod1.id}/revisions`)
        .set('Authorization', as('OFFICE'))
        .send(editBody(2)),
      request(server())
        .post(`/api/pod-documents/${pod1.id}/revisions`)
        .set('Authorization', as('OFFICE'))
        .send(editBody(2)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe(
      'POD_REVISION_CONFLICT',
    );
    const revisions = await prisma.podRevision.findMany({
      where: { podDocumentId: pod1.id },
      orderBy: { revisionNo: 'asc' },
    });
    expect(revisions.map((r: { revisionNo: number }) => r.revisionNo)).toEqual([
      1, 2, 3,
    ]);

    // Revision 1 stays downloadable with its own bytes; revision 3 has none yet.
    const old = await download(pod1.id, 1, 'pdf', 'OFFICE');
    expect(old.subarray(0, 4).toString()).toBe('%PDF');
    const notReady = await request(server())
      .get(`/api/pod-documents/${pod1.id}/revisions/3/pdf`)
      .set('Authorization', as('OFFICE'))
      .expect(409);
    expect(notReady.body.code).toBe('POD_REVISION_NOT_GENERATED');
  });

  it('keeps a failed generation with a stable code and regenerates it', async () => {
    const renderer = app.get(PodRendererService);
    const spy = jest.spyOn(renderer, 'render').mockResolvedValueOnce({
      status: 'ERROR',
      code: 'POD_RENDER_PDF_FAILED',
    });
    const failed = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions/3/generate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    spy.mockRestore();
    expect(failed.body).toMatchObject({
      revisionNo: 3,
      generationStatus: 'FAILED',
      generationErrorCode: 'POD_RENDER_PDF_FAILED',
      files: [],
    });
    const blocked = await request(server())
      .get(`/api/pod-documents/${pod1.id}/revisions/3/pdf`)
      .set('Authorization', as('OFFICE'))
      .expect(409);
    expect(blocked.body.code).toBe('POD_REVISION_NOT_GENERATED');

    const regenerated = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions/3/generate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    expect(regenerated.body.generationStatus).toBe('GENERATED');
    const pdf = await download(pod1.id, 3, 'pdf', 'OFFICE');
    const rev1Pdf = await download(pod1.id, 1, 'pdf', 'OFFICE');
    expect(sha(pdf)).not.toBe(sha(rev1Pdf));
    // Regenerating a GENERATED revision keeps the same files.
    const again = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions/3/generate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    expect(again.body.files).toEqual(regenerated.body.files);
  });

  it('records print requests and reprints the exact stored PDF', async () => {
    const stored = await download(pod1.id, 1, 'pdf', 'OFFICE');
    const printed = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions/1/print`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .buffer(true)
      .parse(binaryParser)
      .expect(201);
    expect(printed.headers['content-type']).toContain('application/pdf');
    expect(sha(printed.body as Buffer)).toBe(sha(stored));
    const events = await prisma.podPrintEvent.findMany({
      where: { podDocumentId: pod1.id },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      revisionNo: 1,
      actorUserId: actors.WAREHOUSE_MANAGER.id,
    });
    await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions/1/print`)
      .set('Authorization', as('WAREHOUSE'))
      .expect(403);
  });

  it('voids with a reason, keeps revisions and files, and releases pallets and FBA warnings', async () => {
    await request(server())
      .post(`/api/pod-documents/${pod1.id}/void`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .send({ reason: 'x' })
      .expect(403);
    const noReason = await request(server())
      .post(`/api/pod-documents/${pod1.id}/void`)
      .set('Authorization', as('OFFICE'))
      .send({ reason: '   ' })
      .expect(400);
    expect(noReason.body.code).toBe('POD_VOID_REASON_REQUIRED');

    // Before void: pod1 (rev 3, pallets for a = default) still counts.
    const voided = await request(server())
      .post(`/api/pod-documents/${pod1.id}/void`)
      .set('Authorization', as('OFFICE'))
      .send({ reason: 'Truck cancelled' })
      .expect(201);
    expect(voided.body).toMatchObject({
      status: 'VOIDED',
      voidReason: 'Truck cancelled',
    });
    const again = await request(server())
      .post(`/api/pod-documents/${pod1.id}/void`)
      .set('Authorization', as('OFFICE'))
      .send({ reason: 'again' })
      .expect(409);
    expect(again.body.code).toBe('POD_VOIDED');
    const edit = await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions`)
      .set('Authorization', as('OFFICE'))
      .send({
        ...savePayload({
          a: { lines: [{ containerLineId: linesA[0].containerLineId }] },
        }),
        expectedRevision: 3,
        idempotencyKey: key(),
      })
      .expect(409);
    expect(edit.body.code).toBe('POD_VOIDED');

    const candidates = await request(server())
      .get('/api/pod-documents/candidates')
      .query({ fulfillmentCenterId: fcId, containerNo: containerNos.a })
      .set('Authorization', as('OFFICE'))
      .expect(200);
    const pod2Pallets = pod2.currentRevision.containers[0].palletCount;
    expect(candidates.body).toMatchObject({
      usedPallets: pod2Pallets,
      defaultPallets: Math.max(0, systemPalletsA - pod2Pallets),
    });
    for (const line of candidates.body.lines) {
      const other = line.warnings.find(
        (w: any) => w.code === 'POD_FBA_ON_OTHER_POD',
      );
      if (line.containerLineId === linesA[0].containerLineId) {
        expect(other.podNumbers).toEqual([pod2.podNumber]);
      } else {
        expect(other).toBeUndefined();
      }
    }

    // Excluding pod2 itself (editing it) shows no usage at all.
    const editing = await request(server())
      .get('/api/pod-documents/candidates')
      .query({
        fulfillmentCenterId: fcId,
        containerNo: containerNos.a,
        excludePodDocumentId: pod2.id,
      })
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(editing.body).toMatchObject({
      usedPallets: 0,
      defaultPallets: systemPalletsA,
    });

    expect(
      await prisma.podRevision.count({ where: { podDocumentId: pod1.id } }),
    ).toBe(3);
    const kept = await download(pod1.id, 1, 'pdf', 'OFFICE');
    expect(kept.subarray(0, 4).toString()).toBe('%PDF');
    await request(server())
      .post(`/api/pod-documents/${pod1.id}/revisions/1/print`)
      .set('Authorization', as('OFFICE'))
      .expect(409);
  });

  it('filters and paginates the archive', async () => {
    const list = (query: Record<string, string | number>) =>
      request(server())
        .get('/api/pod-documents')
        .query(query)
        .set('Authorization', as('WAREHOUSE_MANAGER'))
        .expect(200)
        .then((r) => r.body);
    const ids = (body: any) => body.items.map((item: any) => item.id).sort();

    expect(ids(await list({ podNumber: pod1.podNumber }))).toEqual([pod1.id]);
    expect(
      ids(
        await list({
          fulfillmentCenterId: fcId,
          containerNo: containerNos.a.toLowerCase(),
          pageSize: 100,
        }),
      ),
    ).toEqual(expect.arrayContaining([pod1.id, pod2.id]));
    expect(
      ids(await list({ containerNo: containerNos.b, pageSize: 100 })),
    ).not.toContain(pod1.id);
    expect(
      ids(
        await list({ fbaShipmentId: linesA[0].fbaShipmentId, pageSize: 100 }),
      ),
    ).toEqual(expect.arrayContaining([pod1.id, pod2.id]));
    expect(
      ids(
        await list({ isaId: '12345678901', status: 'VOIDED', pageSize: 100 }),
      ),
    ).toContain(pod1.id);
    expect(
      ids(
        await list({ isaId: '12345678901', status: 'ACTIVE', pageSize: 100 }),
      ),
    ).not.toContain(pod1.id);
    expect(
      ids(
        await list({
          isaId: '12345678901',
          dateFrom: '2026-12-15',
          dateTo: '2026-12-15',
          pageSize: 100,
        }),
      ),
    ).toEqual(expect.arrayContaining([pod1.id, pod2.id]));
    expect(
      ids(
        await list({
          isaId: '12345678901',
          dateFrom: '2026-12-16',
          pageSize: 100,
        }),
      ),
    ).toEqual([]);
    const page = await list({ isaId: '12345678901', pageSize: 1, page: 2 });
    expect(page).toMatchObject({ page: 2, pageSize: 1 });
    expect(page.total).toBeGreaterThanOrEqual(2);
    expect(page.items).toHaveLength(1);
    const bad = await request(server())
      .get('/api/pod-documents')
      .query({ dateFrom: '2026-13-01' })
      .set('Authorization', as('OFFICE'))
      .expect(400);
    expect(bad.body.code).toBeDefined();

    const detail = await request(server())
      .get(`/api/pod-documents/${pod1.id}`)
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(detail.body.revisions.map((r: any) => r.revisionNo)).toEqual([
      1, 2, 3,
    ]);
    expect(detail.body.auditEvents.map((e: any) => e.eventCode)).toEqual(
      expect.arrayContaining([
        'CREATED',
        'REVISED',
        'GENERATION_FAILED',
        'PRINT_REQUESTED',
        'VOIDED',
      ]),
    );
    const rev2 = await request(server())
      .get(`/api/pod-documents/${pod1.id}/revisions/2`)
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(rev2.body.containers[0].lines).toHaveLength(2);
    expect(JSON.stringify(detail.body)).not.toContain(storageRoot);
  });

  it('never changes container, pallet, inventory, scan, loading or wage state', async () => {
    expect(await sideEffectSnapshot()).toEqual(before);
    // Generated files live only under the POD storage folder.
    const entries = await readdir(storageRoot);
    expect(entries).toEqual(expect.arrayContaining(['pod-documents']));
  });

  // ---------- helpers ----------

  function savePayload(groups: {
    a?: Record<string, unknown>;
    b?: Record<string, unknown>;
  }): Record<string, any> {
    return {
      fulfillmentCenterId: fcId,
      isaId: '12345678901',
      appointmentAt: '2026-12-15T16:30:00.000Z',
      deliveryDateText: '',
      idempotencyKey: key(),
      containers: (['a', 'b'] as const)
        .filter((name) => groups[name])
        .map((name) => ({
          containerId: containerIds[name],
          lines: [],
          ...groups[name],
        })),
    };
  }

  function withLine(
    body: Record<string, any>,
    patch: Record<string, unknown>,
  ): Record<string, any> {
    const [first, ...rest] = body.containers;
    return {
      ...body,
      containers: [
        { ...first, lines: [{ ...first.lines[0], ...patch }] },
        ...rest,
      ],
    };
  }

  function withContainer(
    body: Record<string, any>,
    patch: Record<string, unknown>,
  ): Record<string, any> {
    const [first, ...rest] = body.containers;
    return { ...body, containers: [{ ...first, ...patch }, ...rest] };
  }

  async function download(
    podId: string,
    revisionNo: number,
    kind: 'pdf' | 'xlsx',
    role: string,
  ): Promise<Buffer> {
    const response = await request(server())
      .get(`/api/pod-documents/${podId}/revisions/${revisionNo}/${kind}`)
      .set('Authorization', as(role))
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    return response.body as Buffer;
  }

  async function markUnloaded(name: 'a' | 'b'): Promise<void> {
    const payContainer = await prisma.payContainer.create({
      data: {
        payContainerNo: `AMZPOD05-${runId}-${name}`,
        classification: 'OCEAN_CONTAINER',
        status: 'COMPLETED',
        rateAmount: '0.00',
        completedAt: new Date('2026-12-01T18:00:00.000Z'),
        sourceContainers: {
          create: {
            containerId: containerIds[name],
            containerNo: containerNos[name],
          },
        },
      },
    });
    payContainerIds.push(payContainer.id);
  }

  async function sideEffectSnapshot(): Promise<unknown> {
    const ids = Object.values(containerIds);
    const strip = (rows: any[]) =>
      JSON.parse(
        JSON.stringify(rows, (_k, v) =>
          typeof v === 'bigint' ? v.toString() : v,
        ),
      );
    const destinations = await prisma.containerDestination.findMany({
      where: { containerId: { in: ids } },
      orderBy: { id: 'asc' },
    });
    const destinationIds = destinations.map((d: { id: string }) => d.id);
    const pallets = await prisma.pallet.findMany({
      where: { containerDestinationId: { in: destinationIds } },
      orderBy: { id: 'asc' },
    });
    return strip([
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
      await prisma.palletEvent.count({
        where: { palletId: { in: pallets.map((p: { id: string }) => p.id) } },
      }),
      await prisma.loadJobLine.count({ where: { containerId: { in: ids } } }),
      await prisma.inventoryAdjustment.count({
        where: { containerId: { in: ids } },
      }),
      await prisma.payContainer.findMany({
        where: { id: { in: payContainerIds } },
        orderBy: { id: 'asc' },
      }),
      await prisma.correctionFeedback.count({
        where: { containerId: { in: ids } },
      }),
    ]);
  }

  async function createActor(roleCode: string): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: roleCode },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `amzpod05-${roleCode.toLowerCase()}-${runId}`;
    const email = `${id}@example.invalid`;
    const name = `${roleCode} AMZPOD05`;
    await prisma.user.create({
      data: {
        id,
        email,
        name,
        role: roleCode === 'OFFICE' ? 'OFFICE' : 'WAREHOUSE',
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
