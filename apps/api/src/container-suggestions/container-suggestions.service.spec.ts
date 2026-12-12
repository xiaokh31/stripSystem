import { ContainerSuggestionsService } from './container-suggestions.service';
import { PrismaService } from '../prisma/prisma.service';
import { FBA_SEARCH_MIN_LENGTH } from '../common/container-search';

interface QueryRawMock {
  $queryRaw: jest.Mock<
    Promise<Array<{ containerId: string; containerNo: string }>>,
    [TemplateStringsArray, ...unknown[]]
  >;
}

describe('ContainerSuggestionsService', () => {
  let prisma: QueryRawMock;
  let service: ContainerSuggestionsService;

  beforeEach(() => {
    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        { containerId: 'id-exact', containerNo: 'AB12' },
        { containerId: 'id-prefix-a', containerNo: 'AB120' },
        { containerId: 'id-prefix-b', containerNo: 'ab129' },
        { containerId: 'id-contains', containerNo: 'XAB12Y' },
      ]),
    };
    service = new ContainerSuggestionsService(
      prisma as unknown as PrismaService,
    );
  });

  it('trims the query and delegates exact, prefix, then substring ranking to one bounded database query', async () => {
    await expect(
      service.list({ query: '  Ab12  ', limit: 7 }),
    ).resolves.toEqual({
      items: [
        { containerId: 'id-exact', containerNo: 'AB12' },
        { containerId: 'id-prefix-a', containerNo: 'AB120' },
        { containerId: 'id-prefix-b', containerNo: 'ab129' },
        { containerId: 'id-contains', containerNo: 'XAB12Y' },
      ],
    });

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const call = prisma.$queryRaw.mock.calls[0];
    const statement = (call?.[0].join('?') ?? '').replace(/\s+/g, ' ');
    expect(statement).toContain(
      'SELECT "id" AS "containerId", "container_no" AS "containerNo"',
    );
    expect(statement).toContain('LOWER("container_no") =');
    expect(statement).toContain('LOWER("container_no") LIKE');
    expect(statement).toContain('ORDER BY CASE');
    expect(statement).toContain('"container_no" ASC, "id" ASC');
    expect(statement).toContain('LIMIT');
    expect(statement).not.toContain('pallet');
    expect(statement).not.toContain('destination');
    expect(call?.slice(1)).toEqual(['%ab12%', 'ab12', 'ab12%', 7]);
  });

  it('escapes SQL LIKE wildcards so fuzzy search remains literal and explainable', async () => {
    await service.list({ query: String.raw`A%_\\B`, limit: 10 });

    expect(prisma.$queryRaw.mock.calls[0]?.slice(1)).toEqual([
      String.raw`%a\%\_\\\\b%`,
      String.raw`a%_\\b`,
      String.raw`a\%\_\\\\b%`,
      10,
    ]);
  });

  it('returns no suggestions without querying when the trimmed query is empty', async () => {
    await expect(service.list({ query: '   ', limit: 10 })).resolves.toEqual({
      items: [],
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('ContainerSuggestionsService FBA matching (WEB-OPS-10)', () => {
  let prisma: { $queryRaw: jest.Mock };
  let service: ContainerSuggestionsService;

  beforeEach(() => {
    prisma = { $queryRaw: jest.fn() };
    service = new ContainerSuggestionsService(
      prisma as unknown as PrismaService,
    );
  });

  it('finds a container by the last six FBA characters and reports FBA_SHIPMENT_ID as the match source', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        containerId: 'container-fba',
        containerNo: 'TSTU0000001',
        containerNoMatched: false,
        fbaMatched: true,
        matchedFbaShipmentIds: ['FBA19QX4ZK2M'],
        matchedFbaShipmentCount: 1,
      },
    ]);

    await expect(
      service.list({ query: ' qx4 zk2m ', limit: 10 }, { includeFba: true }),
    ).resolves.toEqual({
      items: [
        {
          containerId: 'container-fba',
          containerNo: 'TSTU0000001',
          matchedBy: ['FBA_SHIPMENT_ID'],
          matchedFbaShipmentIds: ['FBA19QX4ZK2M'],
          matchedFbaShipmentCount: 1,
        },
      ],
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const call = prisma.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const statement = call[0].join('?').replace(/\s+/g, ' ');
    expect(statement).toContain('FROM "container_lines" AS l');
    expect(statement).toContain('l."fba_shipment_id" IS NOT NULL');
    expect(statement).toContain('LIMIT');
    expect(call.slice(1)).toContain('%QX4ZK2M%');
  });

  it('lists both sources when the container number and an FBA match', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        containerId: 'both',
        containerNo: 'FBAX0000001',
        containerNoMatched: true,
        fbaMatched: true,
        matchedFbaShipmentIds: ['FBAX1', 'FBAX2', 'FBAX3'],
        matchedFbaShipmentCount: 5,
      },
    ]);
    const result = await service.list(
      { query: 'fbax', limit: 10 },
      { includeFba: true },
    );
    expect(result.items[0]).toMatchObject({
      matchedBy: ['CONTAINER_NO', 'FBA_SHIPMENT_ID'],
      matchedFbaShipmentCount: 5,
    });
  });

  it('matches only container numbers below the FBA threshold, without touching container lines', async () => {
    prisma.$queryRaw.mockResolvedValue([
      { containerId: 'id-1', containerNo: 'ABC1234' },
    ]);
    await expect(
      service.list({ query: ' a b ', limit: 10 }, { includeFba: true }),
    ).resolves.toEqual({
      items: [
        {
          containerId: 'id-1',
          containerNo: 'ABC1234',
          matchedBy: ['CONTAINER_NO'],
          matchedFbaShipmentIds: [],
          matchedFbaShipmentCount: 0,
        },
      ],
    });
    const statement = (prisma.$queryRaw.mock.calls[0]?.[0] as string[]).join(
      '?',
    );
    expect(statement).not.toContain('container_lines');
    expect(FBA_SEARCH_MIN_LENGTH).toBe(4);
  });

  it('keeps the inventory contract byte-for-byte: no FBA query and only identity fields', async () => {
    prisma.$queryRaw.mockResolvedValue([
      { containerId: 'id-1', containerNo: 'ABCD1234567' },
    ]);
    const result = await service.list({ query: 'ABCD1234', limit: 10 });
    expect(result).toEqual({
      items: [{ containerId: 'id-1', containerNo: 'ABCD1234567' }],
    });
    const statement = (prisma.$queryRaw.mock.calls[0]?.[0] as string[]).join(
      '?',
    );
    expect(statement).not.toContain('container_lines');
  });
});
