import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { AsyncJobsService } from './../src/async-jobs/async-jobs.service';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  authHeaderFor,
  configureAuthTestEnv,
  type AuthTestUser,
} from './auth-test-helpers';

/**
 * AMZ-POD-05 rule 4 "save then queue": with the real Redis queue enabled under
 * a queue name owned by this run, saving a POD writes the generation job in
 * the save transaction, dispatches it after commit, and this app's own
 * BullMQ worker renders the PDF and Excel. One real unloading plan is used.
 */
describe('POD generation through the async queue (e2e, real PostgreSQL + Redis)', () => {
  jest.setTimeout(300_000);

  const fixture = resolve(
    __dirname,
    '..',
    '..',
    '..',
    'samples',
    'unloading-plans',
    'TEMU8049804 UNLOADING PLAN.xlsx',
  );
  const FC_CODE = 'YEG2';

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let runId: string;
  let queueName: string;
  let office: AuthTestUser;
  let importId = '';
  let containerId = '';
  let containerNo = '';
  let payContainerId = '';
  let fcId = '';
  let createdFcId: string | null = null;
  let podId = '';
  let bullConnection: Record<string, unknown> | null = null;
  const priorEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    configureAuthTestEnv();
    runId = randomUUID().replaceAll('-', '').slice(0, 10);
    queueName = `amzpod05-queue-${runId}`;
    for (const key of ['STORAGE_ROOT', 'QUEUE_ENABLED', 'QUEUE_NAME']) {
      priorEnv[key] = process.env[key];
    }
    storageRoot = await mkdtemp(join(tmpdir(), `amzpod05q-storage-${runId}-`));
    process.env.STORAGE_ROOT = storageRoot;
    process.env.QUEUE_ENABLED = 'true';
    process.env.QUEUE_NAME = queueName;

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
    expect(app.get(AsyncJobsService).getQueueName()).toBe(queueName);
    bullConnection = app.get(AsyncJobsService).createBullConnectionOptions();

    office = await createOfficeActor();
    const uploaded = await request(app.getHttpServer())
      .post('/api/imports')
      .set('Authorization', authHeaderFor(office))
      .attach('file', fixture);
    expect(uploaded.status).toBe(201);
    importId = uploaded.body.id;
    const parsed = await request(app.getHttpServer())
      .post(`/api/imports/${importId}/parse`)
      .set('Authorization', authHeaderFor(office))
      .send({})
      .expect(201);
    containerId = parsed.body.containers[0].id;
    containerNo = parsed.body.containers[0].containerNo;

    const existing = await prisma.fulfillmentCenter.findUnique({
      where: { code: FC_CODE },
    });
    if (existing) {
      fcId = existing.id;
    } else {
      const created = await prisma.fulfillmentCenter.create({
        data: {
          code: FC_CODE,
          address: '1 Synthetic Test Way, Testville, AB',
          postalCode: 'T0T 0T0',
          createdById: office.id,
        },
      });
      fcId = created.id;
      createdFcId = created.id;
    }
    const payContainer = await prisma.payContainer.create({
      data: {
        payContainerNo: `AMZPOD05Q-${runId}`,
        classification: 'OCEAN_CONTAINER',
        status: 'COMPLETED',
        rateAmount: '0.00',
        completedAt: new Date('2026-12-01T18:00:00.000Z'),
        sourceContainers: { create: { containerId, containerNo } },
      },
    });
    payContainerId = payContainer.id;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (prisma) {
      if (podId) {
        const revisions = await prisma.podRevision.findMany({
          where: { podDocumentId: podId },
          select: { id: true, pdfFileId: true, xlsxFileId: true },
        });
        const revisionIds = revisions.map((r: { id: string }) => r.id);
        await prisma.podAuditEvent.deleteMany({
          where: { podDocumentId: podId },
        });
        await prisma.podPrintEvent.deleteMany({
          where: { podDocumentId: podId },
        });
        await prisma.podDocument.update({
          where: { id: podId },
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
        await prisma.podDocument.delete({ where: { id: podId } });
      }
      if (payContainerId) {
        await prisma.payContainerContainer.deleteMany({
          where: { payContainerId },
        });
        await prisma.payContainer.delete({ where: { id: payContainerId } });
      }
      if (containerId) {
        await prisma.correctionFeedback.deleteMany({ where: { containerId } });
        await prisma.generatedFile.deleteMany({ where: { containerId } });
        await prisma.asyncJob.deleteMany({ where: { containerId } });
        await prisma.containerLine.deleteMany({ where: { containerId } });
        await prisma.containerDestination.deleteMany({
          where: { containerId },
        });
        await prisma.container.delete({ where: { id: containerId } });
      }
      if (importId) {
        await prisma.correctionFeedback.deleteMany({
          where: { importFileId: importId },
        });
        await prisma.parserProfileAuditEvent.deleteMany({
          where: { importFileId: importId },
        });
        await prisma.generatedFile.deleteMany({
          where: { importFileId: importId },
        });
        await prisma.asyncJob.deleteMany({ where: { importFileId: importId } });
        await prisma.importFile.delete({ where: { id: importId } });
      }
      if (createdFcId) {
        await prisma.fulfillmentCenter.delete({ where: { id: createdFcId } });
      }
      if (office) {
        await prisma.userRoleAssignment.deleteMany({
          where: { userId: office.id },
        });
        await prisma.user.delete({ where: { id: office.id } });
      }
      await prisma.$disconnect();
    }
    if (bullConnection) {
      const queue = new Queue(queueName, { connection: bullConnection });
      await queue.obliterate({ force: true });
      await queue.close();
    }
    if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
    for (const [key, value] of Object.entries(priorEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('queues generation on save and the worker records GENERATED with both files', async () => {
    const candidates = await request(app.getHttpServer())
      .get('/api/pod-documents/candidates')
      .query({ fulfillmentCenterId: fcId, containerNo })
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    const saved = await request(app.getHttpServer())
      .post('/api/pod-documents')
      .set('Authorization', authHeaderFor(office))
      .send({
        fulfillmentCenterId: fcId,
        isaId: '9876543210',
        appointmentAt: '2026-12-16T15:00:00.000Z',
        idempotencyKey: `amzpod05q-${runId}`,
        containers: [
          {
            containerId,
            lines: candidates.body.lines.map((line: any) => ({
              containerLineId: line.containerLineId,
            })),
          },
        ],
      })
      .expect(201);
    podId = saved.body.id;
    expect(saved.body.generationJobId).toEqual(expect.any(String));

    const revisionId = saved.body.currentRevision.id as string;
    const deadline = Date.now() + 180_000;
    let revision: any;
    do {
      await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));
      revision = await prisma.podRevision.findUniqueOrThrow({
        where: { id: revisionId },
      });
    } while (revision.generationStatus === 'QUEUED' && Date.now() < deadline);

    expect(revision).toMatchObject({
      generationStatus: 'GENERATED',
      generationErrorCode: null,
      generationAttempt: 1,
    });
    expect(revision.pdfFileId).toEqual(expect.any(String));
    expect(revision.xlsxFileId).toEqual(expect.any(String));
    const job = await prisma.asyncJob.findUniqueOrThrow({
      where: { id: saved.body.generationJobId },
    });
    expect(job).toMatchObject({
      jobType: 'POD_DOCUMENT_GENERATION',
      targetType: 'POD_REVISION',
      targetId: revisionId,
      queueName,
    });
    // The job row is marked SUCCEEDED right after the business call returns.
    const jobDeadline = Date.now() + 30_000;
    let jobStatus = job.status as string;
    while (jobStatus !== 'SUCCEEDED' && Date.now() < jobDeadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      jobStatus = (
        await prisma.asyncJob.findUniqueOrThrow({ where: { id: job.id } })
      ).status;
    }
    expect(jobStatus).toBe('SUCCEEDED');

    const pdf = await request(app.getHttpServer())
      .get(`/api/pod-documents/${podId}/revisions/1/pdf`)
      .set('Authorization', authHeaderFor(office))
      .buffer(true)
      .parse((response, callback) => {
        const stream = response as unknown as NodeJS.ReadableStream;
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        stream.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  async function createOfficeActor(): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'OFFICE' },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `amzpod05q-office-${runId}`;
    const email = `${id}@example.invalid`;
    await prisma.user.create({
      data: {
        id,
        email,
        name: 'OFFICE AMZPOD05Q',
        role: 'OFFICE',
        isActive: true,
        roleAssignments: { create: { id: `${id}-role`, roleId: role.id } },
      },
    });
    return {
      id,
      email,
      name: 'OFFICE AMZPOD05Q',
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
