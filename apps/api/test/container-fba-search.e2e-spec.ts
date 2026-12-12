import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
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

interface SuggestionItem {
  containerId: string;
  containerNo: string;
  matchedBy?: string[];
  matchedFbaShipmentIds?: string[];
  matchedFbaShipmentCount?: number;
}

interface IndexItem extends SuggestionItem {
  isConsolidated: boolean;
}

/**
 * WEB-OPS-10 against real PostgreSQL.
 * - Synthetic boundary rows (unique run prefix) prove the matching rules:
 *   one FBA in two containers, several lines in one container, empty FBA,
 *   LIKE wildcards, the 4-character threshold, ranking and filter combinations.
 * - One real unloading plan is imported and parsed by the real worker, then a
 *   fragment of one of its FBA values finds that container.
 * The run owns and removes every row it creates. Assertions use counts and ids
 * only; no business value is printed.
 */
describe('Container search by FBA Shipment ID (e2e, real PostgreSQL)', () => {
  jest.setTimeout(240_000);

  const repoRoot = resolve(__dirname, '..', '..', '..');
  const realSample = join(
    repoRoot,
    'samples',
    'unloading-plans',
    'EGSU0078026 UNLOADING PLAN.xlsx',
  );

  let app: INestApplication<App>;
  let prisma: any;
  let storageRoot: string;
  let priorStorageRoot: string | undefined;
  let runId: string;
  let office: AuthTestUser;
  const importIds: string[] = [];
  const containerIds: string[] = [];
  const ids: Record<string, string> = {};
  let sharedFba: string;
  let tail: string;

  beforeAll(async () => {
    configureAuthTestEnv();
    runId = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
    priorStorageRoot = process.env.STORAGE_ROOT;
    storageRoot = await mkdtemp(join(tmpdir(), `webops10-storage-${runId}-`));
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

    // Synthetic boundary data. The FBA tail is unique per run so the shared
    // local database cannot add matches.
    // Letters outside the hex alphabet of runId: no accidental substring hits.
    const alphabet = 'GHJKMNPQRSTVXYZ';
    tail = Array.from(
      { length: 7 },
      () => alphabet[Math.floor(Math.random() * alphabet.length)],
    ).join('');
    sharedFba = `FBA19${tail}`;
    ids.a = await createContainer(`WAAA${runId}`, [
      sharedFba,
      sharedFba,
      `FBA20${tail}`,
      null,
    ]);
    ids.b = await createContainer(`WBBB${runId}`, [sharedFba], {
      isConsolidated: true,
    });
    ids.empty = await createContainer(`WCCC${runId}`, [null, '']);
    // The container number itself contains the tail: number + FBA both match.
    ids.both = await createContainer(`W${tail}D${runId.slice(6)}`, [
      `FBA21${tail}`,
    ]);
    // Literal wildcard characters must stay literal.
    ids.wild = await createContainer(`WEEE${runId}`, [`FBAX%_\\${runId}`]);
    ids.many = await createContainer(`WFFF${runId}`, [
      `FBA01${tail}`,
      `FBA02${tail}`,
      `FBA03${tail}`,
      `FBA04${tail}`,
      `FBA05${tail}`,
    ]);
    // Ranking inside the FBA group: exact, then prefix, then substring.
    ids.exact = await createContainer(`WZZZ${runId}`, [tail]);
    ids.prefix = await createContainer(`WYYY${runId}`, [`${tail}9`]);
  });

  afterAll(async () => {
    if (prisma) {
      if (containerIds.length) {
        await prisma.correctionFeedback.deleteMany({
          where: { containerId: { in: containerIds } },
        });
        await prisma.generatedFile.deleteMany({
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

  it('lists every container of one FBA once, from a full value, the last six characters, spaces or lower case', async () => {
    const queries = [
      sharedFba,
      tail.slice(-6),
      ` ${sharedFba.slice(0, 5).toLowerCase()} ${sharedFba.slice(5)} `,
      `${tail.slice(0, 3)}\n${tail.slice(3)}`.toLowerCase(),
    ];
    for (const query of queries) {
      const list = await listContainers({ containerNo: query });
      const own = ownItems(list);
      expect(own.filter((item) => item.containerId === ids.a)).toHaveLength(1);
      expect(own.filter((item) => item.containerId === ids.b)).toHaveLength(1);
      expect(own.map((item) => item.containerId)).not.toContain(ids.empty);

      const suggestions = ownItems(await suggest(query));
      expect(
        suggestions.filter((item) => item.containerId === ids.a),
      ).toHaveLength(1);
      expect(
        suggestions.filter((item) => item.containerId === ids.b),
      ).toHaveLength(1);
    }

    const full = ownItems(await listContainers({ containerNo: sharedFba }));
    expect(full.map((item) => item.containerId).sort()).toEqual(
      [ids.a, ids.b].sort(),
    );
    const a = full.find((item) => item.containerId === ids.a)!;
    expect(a.matchedBy).toEqual(['FBA_SHIPMENT_ID']);
    // Two lines with the same FBA count once.
    expect(a.matchedFbaShipmentIds).toEqual([sharedFba]);
    expect(a.matchedFbaShipmentCount).toBe(1);
  });

  it('caps the matched FBA list at three ascending values plus the total, and ranks number matches first', async () => {
    const suggestions = ownItems(await suggest(tail, 20));
    const many = suggestions.find((item) => item.containerId === ids.many)!;
    expect(many.matchedFbaShipmentIds).toEqual([
      `FBA01${tail}`,
      `FBA02${tail}`,
      `FBA03${tail}`,
    ]);
    expect(many.matchedFbaShipmentCount).toBe(5);

    // Container number + FBA: listed once, both sources, in the number group.
    expect(suggestions[0]).toMatchObject({
      containerId: ids.both,
      matchedBy: ['CONTAINER_NO', 'FBA_SHIPMENT_ID'],
    });
    expect(
      suggestions.filter((item) => item.containerId === ids.both),
    ).toHaveLength(1);
    const fbaOnly = suggestions.slice(1);
    expect(
      fbaOnly.every((item) => item.matchedBy?.join() === 'FBA_SHIPMENT_ID'),
    ).toBe(true);
    // FBA group: exact, prefix, then substrings in container number order.
    expect(fbaOnly.map((item) => item.containerId)).toEqual([
      ids.exact,
      ids.prefix,
      ids.a,
      ids.b,
      ids.many,
    ]);

    // limit counts containers, not lines.
    const limited = await suggest(tail, 2);
    expect(limited.map((item) => item.containerId)).toEqual([
      ids.both,
      ids.exact,
    ]);
  });

  it('keeps the number-only contract below four characters and never matches empty FBA lines', async () => {
    const short = await suggest(tail.slice(-3));
    expect(
      ownItems(short).every(
        (item) => item.matchedBy?.join() === 'CONTAINER_NO',
      ),
    ).toBe(true);
    expect(ownItems(short).map((item) => item.containerId)).toEqual([ids.both]);
    const shortList = ownItems(
      await listContainers({ containerNo: tail.slice(-3) }),
    );
    expect(shortList.map((item) => item.containerId)).toEqual([ids.both]);

    // Wildcards are literal: "%_" only finds the container that has them.
    const wildcard = ownItems(
      await listContainers({ containerNo: `X%_\\${runId}` }),
    );
    expect(wildcard.map((item) => item.containerId)).toEqual([ids.wild]);
    const notWildcard = ownItems(
      await listContainers({ containerNo: `FBA_9${tail}` }),
    );
    expect(notWildcard).toHaveLength(0);

    const nothing = await listContainers({ containerNo: `NONE${runId}` });
    expect(nothing).toEqual([]);
  });

  it('combines the FBA search with the consolidated filter, lifecycle filter and every sort', async () => {
    const consolidated = ownItems(
      await listContainers({ containerNo: sharedFba, consolidated: 'true' }),
    );
    expect(consolidated.map((item) => item.containerId)).toEqual([ids.b]);
    expect(consolidated[0]?.isConsolidated).toBe(true);
    const plain = ownItems(
      await listContainers({ containerNo: sharedFba, consolidated: 'false' }),
    );
    expect(plain.map((item) => item.containerId)).toEqual([ids.a]);
    const lifecycle = ownItems(
      await listContainers({
        containerNo: sharedFba,
        lifecycleStatus: 'LOADED',
      }),
    );
    expect(lifecycle).toEqual([]);
    const asc = ownItems(
      await listContainers({
        containerNo: sharedFba,
        sort: 'containerNo',
        direction: 'asc',
      }),
    );
    expect(asc.map((item) => item.containerId)).toEqual([ids.a, ids.b]);
    const desc = ownItems(
      await listContainers({
        containerNo: sharedFba,
        sort: 'containerNo',
        direction: 'desc',
      }),
    );
    expect(desc.map((item) => item.containerId)).toEqual([ids.b, ids.a]);
  });

  it('leaves the inventory suggestion contract without FBA matching', async () => {
    const response = await request(app.getHttpServer())
      .get(
        `/api/inventory/container-suggestions?query=${encodeURIComponent(sharedFba)}`,
      )
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(response.body).toEqual({ items: [] });
    const byNumber = await request(app.getHttpServer())
      .get(
        `/api/inventory/container-suggestions?query=${encodeURIComponent(`WAAA${runId}`)}`,
      )
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    expect(byNumber.body).toEqual({
      items: [{ containerId: ids.a, containerNo: `WAAA${runId}` }],
    });
  });

  it('finds a real imported container from a fragment of one of its FBA values', async () => {
    const uploaded = await request(app.getHttpServer())
      .post('/api/imports')
      .set('Authorization', authHeaderFor(office))
      .attach('file', realSample);
    expect(uploaded.status).toBe(201);
    importIds.push(uploaded.body.id);
    const parsed = await request(app.getHttpServer())
      .post(`/api/imports/${uploaded.body.id}/parse`)
      .set('Authorization', authHeaderFor(office))
      .send({})
      .expect(201);
    expect(parsed.body.containers).toHaveLength(1);
    const containerId: string = parsed.body.containers[0].id;
    containerIds.push(containerId);

    const lines: Array<{ fbaShipmentId: string | null }> =
      await prisma.containerLine.findMany({
        where: { containerId, fbaShipmentId: { not: null } },
        select: { fbaShipmentId: true },
        orderBy: { lineNo: 'asc' },
      });
    const single = lines
      .map((line) => line.fbaShipmentId ?? '')
      .find((value) => /^[A-Z0-9]{8,}$/.test(value));
    expect(single).toBeDefined();
    const fragment = single!.slice(-6).toLowerCase();

    const list = await listContainers({ containerNo: fragment });
    const hit = list.filter((item) => item.containerId === containerId);
    expect(hit).toHaveLength(1);
    expect(hit[0]?.matchedBy).toContain('FBA_SHIPMENT_ID');
    const suggestions = await suggest(fragment, 20);
    expect(
      suggestions.filter((item) => item.containerId === containerId),
    ).toHaveLength(1);
  });

  async function suggest(query: string, limit = 10): Promise<SuggestionItem[]> {
    const response = await request(app.getHttpServer())
      .get(
        `/api/containers/suggestions?limit=${limit}&query=${encodeURIComponent(query)}`,
      )
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    return response.body.items as SuggestionItem[];
  }

  async function listContainers(
    params: Record<string, string>,
  ): Promise<IndexItem[]> {
    const search = new URLSearchParams(params);
    const response = await request(app.getHttpServer())
      .get(`/api/containers?${search.toString()}`)
      .set('Authorization', authHeaderFor(office))
      .expect(200);
    return response.body.items as IndexItem[];
  }

  function ownItems<T extends SuggestionItem>(items: T[]): T[] {
    const own = new Set(Object.values(ids));
    return items.filter((item) => own.has(item.containerId));
  }

  async function createContainer(
    containerNo: string,
    fbaValues: Array<string | null>,
    extra: { isConsolidated?: boolean } = {},
  ): Promise<string> {
    const container = await prisma.container.create({
      data: {
        containerNo,
        status: 'PARSED',
        isConsolidated: extra.isConsolidated ?? false,
        lines: {
          create: fbaValues.map((fbaShipmentId, index) => ({
            lineNo: index + 1,
            rawJson: { synthetic: 'WEB-OPS-10' },
            fbaShipmentId,
          })),
        },
      },
      select: { id: true },
    });
    containerIds.push(container.id);
    return container.id as string;
  }

  async function createOfficeActor(): Promise<AuthTestUser> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'OFFICE' },
      include: { permissions: { include: { permission: true } } },
    });
    const id = `webops10-office-${runId.toLowerCase()}`;
    const email = `${id}@example.invalid`;
    await prisma.user.create({
      data: {
        id,
        email,
        name: 'OFFICE WEBOPS10',
        role: 'OFFICE',
        isActive: true,
        roleAssignments: { create: { id: `${id}-role`, roleId: role.id } },
      },
    });
    return {
      id,
      email,
      name: 'OFFICE WEBOPS10',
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
