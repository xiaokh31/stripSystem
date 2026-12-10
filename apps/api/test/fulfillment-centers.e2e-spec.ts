import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
import { warehouseListWorkbook } from './warehouse-list-workbook';

/**
 * AMZ-POD-04 Warehouse List against real PostgreSQL: the migration's role
 * grants, unique code (including inactive rows), RESTRICT delete, audit rows
 * and the upload-preview-confirm import. All Fulfillment Center codes and
 * addresses are SYNTHETIC and prefixed per run; cleanup removes exactly them.
 */
describe('Fulfillment Center Warehouse List (e2e, real PostgreSQL)', () => {
  jest.setTimeout(180_000);

  const realTemplate = resolve(
    __dirname,
    '..',
    '..',
    '..',
    'samples',
    'templates',
    'POD 模版.xlsx',
  );

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let priorStorageRoot: string | undefined;
  let prefix: string;
  const actors: Record<string, AuthTestUser> = {};
  const importIds = new Set<string>();
  let refTable: string | null = null;

  const code = (suffix: string) => `${prefix}${suffix}`;
  const server = () => app.getHttpServer();
  const as = (role: string) => authHeaderFor(actors[role]);

  beforeAll(async () => {
    configureAuthTestEnv();
    // Q + 6 random upper-case letters/digits: unique per run, 9-10 char codes.
    prefix = `Q${randomBytes(6)
      .toString('base64')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .padEnd(6, 'X')
      .slice(0, 6)}`;
    priorStorageRoot = process.env.STORAGE_ROOT;
    storageRoot = await mkdtemp(join(tmpdir(), `amzpod04-storage-`));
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
  });

  afterAll(async () => {
    if (prisma) {
      if (refTable) {
        await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${refTable}"`);
      }
      const centers = await prisma.fulfillmentCenter.findMany({
        where: { code: { startsWith: prefix } },
        select: { id: true },
      });
      await prisma.fulfillmentCenterAuditEvent.deleteMany({
        where: {
          OR: [
            { codeSnapshot: { startsWith: prefix } },
            { importId: { in: [...importIds] } },
            {
              fulfillmentCenterId: {
                in: centers.map((c: { id: string }) => c.id),
              },
            },
          ],
        },
      });
      await prisma.fulfillmentCenter.deleteMany({
        where: { code: { startsWith: prefix } },
      });
      await prisma.fulfillmentCenterImport.deleteMany({
        where: { id: { in: [...importIds] } },
      });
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

  it('enforces RBAC: OFFICE manages, WAREHOUSE_MANAGER reads, other roles get 403', async () => {
    await request(server()).get('/api/fulfillment-centers').expect(401);
    await request(server())
      .get('/api/fulfillment-centers')
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);
    for (const role of ['WAREHOUSE', 'HR_MANAGER']) {
      const denied = await request(server())
        .get('/api/fulfillment-centers')
        .set('Authorization', as(role))
        .expect(403);
      expect(denied.body.code).toBe('FORBIDDEN');
    }
    const body = {
      code: code('R'),
      address: '1 Rbac Way, Testville, AB',
      postalCode: 'T0T 0T0',
    };
    await request(server())
      .post('/api/fulfillment-centers')
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .send(body)
      .expect(403);
    await request(server())
      .post('/api/fulfillment-centers/imports')
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .attach('file', warehouseListWorkbook([]), 'list.xlsx')
      .expect(403);
    expect(
      await prisma.fulfillmentCenter.count({ where: { code: code('R') } }),
    ).toBe(0);
  });

  it('creates, validates, edits, deactivates and reactivates with audit', async () => {
    const created = await request(server())
      .post('/api/fulfillment-centers')
      .set('Authorization', as('OFFICE'))
      .send({
        code: ` ${code('A').toLowerCase()} `,
        address: '1  Audit Way, Testville, AB',
        postalCode: 't0t0t0',
      })
      .expect(201);
    expect(created.body).toMatchObject({
      code: code('A'),
      address: '1 Audit Way, Testville, AB',
      postalCode: 'T0T 0T0',
      printAddress: `${code('A')}, 1 Audit Way, Testville, AB T0T 0T0`,
      active: true,
      source: 'MANUAL',
      createdById: actors.OFFICE.id,
    });
    const id = created.body.id as string;

    const invalidCases: Array<[Record<string, string>, number, string]> = [
      [
        { code: code('A'), address: 'x', postalCode: 'T0T 0T0' },
        409,
        'FC_CODE_DUPLICATE',
      ],
      [
        { code: 'Q', address: 'x', postalCode: 'T0T 0T0' },
        400,
        'FC_CODE_INVALID',
      ],
      [
        { code: code('B'), address: 'x'.repeat(201), postalCode: 'T0T 0T0' },
        400,
        'FC_ADDRESS_INVALID',
      ],
      [
        { code: code('B'), address: 'x', postalCode: 'T0T 0TW' },
        400,
        'FC_POSTAL_CODE_INVALID',
      ],
    ];
    for (const [payload, status, errorCode] of invalidCases) {
      const response = await request(server())
        .post('/api/fulfillment-centers')
        .set('Authorization', as('OFFICE'))
        .send(payload)
        .expect(status);
      expect(response.body.code).toBe(errorCode);
    }
    expect(
      await prisma.fulfillmentCenter.count({ where: { code: code('B') } }),
    ).toBe(0);

    await request(server())
      .post(`/api/fulfillment-centers/${id}/deactivate`)
      .set('Authorization', as('OFFICE'))
      .expect(201)
      .expect((response) => expect(response.body.active).toBe(false));

    // Inactive rows still own their code.
    const duplicateInactive = await request(server())
      .post('/api/fulfillment-centers')
      .set('Authorization', as('OFFICE'))
      .send({ code: code('A'), address: 'x', postalCode: 'T0T 0T0' })
      .expect(409);
    expect(duplicateInactive.body.code).toBe('FC_CODE_DUPLICATE');

    const activeList = await request(server())
      .get(`/api/fulfillment-centers?status=active&q=${prefix}`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);
    expect(
      activeList.body.items.map((item: { code: string }) => item.code),
    ).not.toContain(code('A'));
    const inactiveList = await request(server())
      .get(`/api/fulfillment-centers?status=inactive&q=${prefix.toLowerCase()}`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);
    expect(
      inactiveList.body.items.map((item: { code: string }) => item.code),
    ).toContain(code('A'));
    // An inactive record stays readable (old PODs keep reading it).
    await request(server())
      .get(`/api/fulfillment-centers/${id}`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);

    await request(server())
      .patch(`/api/fulfillment-centers/${id}`)
      .set('Authorization', as('OFFICE'))
      .send({
        address: '2 Audit Way, Testville, AB T1T 1T1',
        postalCode: 'T1T 1T1',
      })
      .expect(200)
      .expect((response) =>
        expect(response.body.printAddress).toBe(
          `${code('A')}, 2 Audit Way, Testville, AB T1T 1T1`,
        ),
      );
    await request(server())
      .post(`/api/fulfillment-centers/${id}/activate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);

    const audit = await request(server())
      .get(`/api/fulfillment-centers/${id}/audit-events`)
      .set('Authorization', as('WAREHOUSE_MANAGER'))
      .expect(200);
    const events = [...audit.body.items].reverse();
    expect(
      events.map((event: { eventCode: string }) => event.eventCode),
    ).toEqual(['CREATED', 'DEACTIVATED', 'UPDATED', 'ACTIVATED']);
    for (const event of events) {
      expect(event.actorUserId).toBe(actors.OFFICE.id);
      expect(Number.isNaN(Date.parse(event.occurredAt))).toBe(false);
    }
    expect(events[2].before).toMatchObject({ postalCode: 'T0T 0T0' });
    expect(events[2].after).toMatchObject({ postalCode: 'T1T 1T1' });
  });

  it('deletes unreferenced records with audit and refuses referenced ones (FC_IN_USE)', async () => {
    const free = await createCenter(
      code('D'),
      '4 Delete Way, AB T0T 0T0',
      'T0T 0T0',
    );
    await request(server())
      .delete(`/api/fulfillment-centers/${free}`)
      .set('Authorization', as('OFFICE'))
      .expect(200);
    expect(await prisma.fulfillmentCenter.count({ where: { id: free } })).toBe(
      0,
    );
    const deleted = await prisma.fulfillmentCenterAuditEvent.findFirst({
      where: { fulfillmentCenterId: free, eventCode: 'DELETED' },
    });
    expect(deleted).toMatchObject({
      codeSnapshot: code('D'),
      actorUserId: actors.OFFICE.id,
      before: expect.objectContaining({ code: code('D') }),
    });

    // AMZ-POD-05 PODs reference fulfillment_centers with ON DELETE RESTRICT.
    // A scratch table with the same constraint proves the delete guard now.
    const used = await createCenter(
      code('U'),
      '5 Used Way, AB T0T 0T0',
      'T0T 0T0',
    );
    refTable = `e2e_fc_ref_${prefix.toLowerCase()}`;
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "${refTable}" (fc_id TEXT NOT NULL REFERENCES fulfillment_centers(id) ON DELETE RESTRICT)`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "${refTable}" (fc_id) VALUES ($1)`,
      used,
    );
    const refused = await request(server())
      .delete(`/api/fulfillment-centers/${used}`)
      .set('Authorization', as('OFFICE'))
      .expect(409);
    expect(refused.body.code).toBe('FC_IN_USE');
    expect(await prisma.fulfillmentCenter.count({ where: { id: used } })).toBe(
      1,
    );
    expect(
      await prisma.fulfillmentCenterAuditEvent.count({
        where: { fulfillmentCenterId: used, eventCode: 'DELETED' },
      }),
    ).toBe(0);
    // Deactivation is still allowed.
    await request(server())
      .post(`/api/fulfillment-centers/${used}/deactivate`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    await prisma.$executeRawUnsafe(`DROP TABLE "${refTable}"`);
    refTable = null;
  });

  it('imports a synthetic Warehouse List: preview, confirm in one transaction, idempotent by SHA-256', async () => {
    const baseline = await prefixCount();
    await createCenter(
      code('S'),
      '10 Same Way, Testville, AB T2T 2T2',
      'T2T 2T2',
    );
    await createCenter(
      code('C'),
      '11 Old Way, Testville, AB T3T 3T3',
      'T3T 3T3',
    );
    const workbook = warehouseListWorkbook([
      [code('N1'), '20 New Way, Testville, AB T4T 4T4'],
      [code('N2').toLowerCase(), '21 New Way, Testville, AB T5T 5T5'],
      [code('S'), '10 Same Way, Testville, AB T2T 2T2'],
      [code('C'), '11 Changed Way, Testville, AB T3T 3T3'],
      [code('P'), '22 Bad Postal Way, Testville, ON L5R 4JW'],
      [code('M'), '23 No Postal Way, Testville, AB'],
      [code('N1'), '24 Duplicate Way, Testville, AB T6T 6T6'],
    ]);

    const preview = await request(server())
      .post('/api/fulfillment-centers/imports')
      .set('Authorization', as('OFFICE'))
      .attach('file', workbook, 'warehouse-list.xlsx')
      .expect(201);
    importIds.add(preview.body.id);
    expect(preview.body.status).toBe('PREVIEWED');
    expect(preview.body.counts).toEqual({
      rowCount: 7,
      newCount: 2,
      sameCount: 1,
      conflictCount: 1,
      invalidCount: 3,
    });
    expect(
      preview.body.previewRows.map(
        (row: { code: string; resultCode: string }) => [
          row.code,
          row.resultCode,
        ],
      ),
    ).toEqual([
      [code('N1'), 'FC_IMPORT_NEW'],
      [code('N2'), 'FC_IMPORT_NEW'],
      [code('S'), 'FC_IMPORT_SAME'],
      [code('C'), 'FC_IMPORT_CONFLICT'],
      [code('P'), 'FC_POSTAL_CODE_INVALID'],
      [code('M'), 'FC_POSTAL_CODE_INVALID'],
      [code('N1'), 'FC_IMPORT_DUPLICATE_IN_FILE'],
    ]);
    // Preview writes nothing to the Warehouse List.
    expect(await prefixCount()).toBe(baseline + 2);
    // The original bytes are preserved by SHA-256.
    const batch = await prisma.fulfillmentCenterImport.findUniqueOrThrow({
      where: { id: preview.body.id },
    });
    expect(batch.uploadedById).toBe(actors.OFFICE.id);
    expect((await readFile(batch.storedPath)).equals(workbook)).toBe(true);

    const confirmed = await request(server())
      .post(`/api/fulfillment-centers/imports/${preview.body.id}/confirm`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    expect(confirmed.body).toMatchObject({
      status: 'CONFIRMED',
      createdCount: 2,
      createdCodes: [code('N1'), code('N2')],
      alreadyConfirmed: false,
      confirmedById: actors.OFFICE.id,
    });
    // Results carry codes and counts only.
    for (const row of confirmed.body.resultRows) {
      expect(Object.keys(row).sort()).toEqual([
        'code',
        'resultCode',
        'rowNo',
        'status',
      ]);
    }
    const imported = await prisma.fulfillmentCenter.findMany({
      where: { importId: preview.body.id },
      orderBy: { code: 'asc' },
    });
    expect(
      imported.map((item: any) => [item.code, item.postalCode, item.source]),
    ).toEqual([
      [code('N1'), 'T4T 4T4', 'IMPORT'],
      [code('N2'), 'T5T 5T5', 'IMPORT'],
    ]);
    expect(imported[1].address).toBe('21 New Way, Testville, AB T5T 5T5');
    // The conflicting record was not overwritten.
    expect(
      (
        await prisma.fulfillmentCenter.findUnique({
          where: { code: code('C') },
        })
      ).address,
    ).toBe('11 Old Way, Testville, AB T3T 3T3');
    const auditEvents = await prisma.fulfillmentCenterAuditEvent.findMany({
      where: { importId: preview.body.id },
    });
    expect(
      auditEvents.filter((event: any) => event.eventCode === 'CREATED'),
    ).toHaveLength(2);
    const batchEvent = auditEvents.find(
      (event: any) => event.eventCode === 'IMPORT_CONFIRMED',
    );
    expect(batchEvent).toMatchObject({
      actorUserId: actors.OFFICE.id,
      after: expect.objectContaining({
        fileSha256: preview.body.fileSha256,
        createdCount: 2,
        counts: preview.body.counts,
      }),
    });

    // Confirming the same batch again is a replay.
    const replay = await request(server())
      .post(`/api/fulfillment-centers/imports/${preview.body.id}/confirm`)
      .set('Authorization', as('OFFICE'))
      .expect(201);
    expect(replay.body).toMatchObject({
      alreadyConfirmed: true,
      createdCount: 2,
    });

    // Uploading and confirming the same file (same SHA-256) creates nothing.
    const again = await request(server())
      .post('/api/fulfillment-centers/imports')
      .set('Authorization', as('OFFICE'))
      .attach('file', workbook, 'warehouse-list.xlsx')
      .expect(201);
    importIds.add(again.body.id);
    expect(again.body.fileSha256).toBe(preview.body.fileSha256);
    expect(again.body.counts).toMatchObject({ newCount: 0, sameCount: 3 });
    await request(server())
      .post(`/api/fulfillment-centers/imports/${again.body.id}/confirm`)
      .set('Authorization', as('OFFICE'))
      .expect(201)
      .expect((response) => expect(response.body.createdCount).toBe(0));
    expect(await prefixCount()).toBe(baseline + 4);
  });

  it('rejects workbooks without the sheet or headers, macro packages and non-xlsx files', async () => {
    const cases: Array<[Buffer, string, string]> = [
      [
        warehouseListWorkbook([[code('X'), 'a T0T 0T0']], {
          sheetName: 'Sheet1',
        }),
        'a.xlsx',
        'FC_IMPORT_SHEET_INVALID',
      ],
      [
        warehouseListWorkbook([], { header: ['Warehouse#', 'POD Address'] }),
        'b.xlsx',
        'FC_IMPORT_SHEET_INVALID',
      ],
      [
        warehouseListWorkbook([], { macro: true }),
        'c.xlsx',
        'FC_IMPORT_MACRO_REJECTED',
      ],
      [Buffer.from('not a workbook'), 'd.xlsx', 'FC_IMPORT_FILE_INVALID'],
      [warehouseListWorkbook([]), 'e.csv', 'FC_IMPORT_FILE_INVALID'],
    ];
    for (const [bytes, filename, expected] of cases) {
      const response = await request(server())
        .post('/api/fulfillment-centers/imports')
        .set('Authorization', as('OFFICE'))
        .attach('file', bytes, filename)
        .expect(400);
      expect(response.body.code).toBe(expected);
    }
    await request(server())
      .post('/api/fulfillment-centers/imports')
      .set('Authorization', as('OFFICE'))
      .expect(400)
      .expect((response) =>
        expect(response.body.code).toBe('FC_IMPORT_FILE_REQUIRED'),
      );
  });

  (existsSync(realTemplate) ? it : it.skip)(
    'previews the real office template (counts only, not confirmed)',
    async () => {
      const preview = await request(server())
        .post('/api/fulfillment-centers/imports')
        .set('Authorization', as('OFFICE'))
        .attach('file', realTemplate)
        .expect(201);
      importIds.add(preview.body.id);
      const invalidByCode: Record<string, number> = {};
      for (const row of preview.body.previewRows) {
        if (row.status === 'INVALID') {
          invalidByCode[row.resultCode] =
            (invalidByCode[row.resultCode] ?? 0) + 1;
        }
      }
      // Counts only: real addresses are never printed by the test.
      console.log(
        `AMZ-POD-04 real template preview counts: ${JSON.stringify(preview.body.counts)} invalid=${JSON.stringify(invalidByCode)}`,
      );
      expect(preview.body.counts.rowCount).toBe(28);
      expect(invalidByCode).toEqual({ FC_POSTAL_CODE_INVALID: 1 });
      expect(
        preview.body.counts.newCount +
          preview.body.counts.sameCount +
          preview.body.counts.conflictCount,
      ).toBe(27);
    },
  );

  async function prefixCount(): Promise<number> {
    return prisma.fulfillmentCenter.count({
      where: { code: { startsWith: prefix } },
    });
  }

  async function createCenter(
    fcCode: string,
    address: string,
    postalCode: string,
  ): Promise<string> {
    const response = await request(server())
      .post('/api/fulfillment-centers')
      .set('Authorization', as('OFFICE'))
      .send({ code: fcCode, address, postalCode })
      .expect(201);
    return response.body.id as string;
  }

  async function createActor(roleCode: string): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: roleCode },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `amzpod04-${roleCode.toLowerCase()}-${prefix.toLowerCase()}`;
    const email = `${id}@example.invalid`;
    const name = `${roleCode} AMZPOD04`;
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
