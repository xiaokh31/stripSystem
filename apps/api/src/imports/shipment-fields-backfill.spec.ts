import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runShipmentFieldsBackfill } from './shipment-fields-backfill';

// Boundary logic only: real-sample behavior is covered against PostgreSQL in
// test/shipment-fields-backfill.e2e-spec.ts.
describe('runShipmentFieldsBackfill (AMZ-POD-03)', () => {
  let storageRoot: string;
  let sourcePath: string;
  let sourceSha: string;

  beforeEach(async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'amzpod03-unit-'));
    sourcePath = join(storageRoot, 'source.xlsx');
    await writeFile(sourcePath, 'source bytes');
    sourceSha = createHash('sha256').update('source bytes').digest('hex');
  });

  afterEach(async () => {
    await rm(storageRoot, { recursive: true, force: true });
  });

  function fakePrisma(containers: any[], lines: any[], profiles: any[] = []) {
    const prisma: any = {
      container: {
        findMany: jest.fn().mockResolvedValue(containers),
      },
      containerLine: {
        count: jest.fn(({ where }) =>
          Promise.resolve(
            lines.filter((line) => line.containerId === where.containerId)
              .length,
          ),
        ),
        findMany: jest.fn(({ where }) =>
          Promise.resolve(
            lines
              .filter((line) => line.containerId === where.containerId)
              .map((line) => ({ ...line })),
          ),
        ),
        updateMany: jest.fn(({ where, data }) => {
          const line = lines.find(
            (item) =>
              item.id === where.id &&
              item.updatedAt.getTime() === where.updatedAt.getTime(),
          );
          if (!line) return Promise.resolve({ count: 0 });
          Object.assign(line, data);
          return Promise.resolve({ count: 1 });
        }),
      },
      parserProfileVersion: {
        findUnique: jest.fn(({ where }) =>
          Promise.resolve(
            profiles.find((profile) => profile.id === where.id) ?? null,
          ),
        ),
      },
      $executeRawUnsafe: jest.fn().mockResolvedValue(1),
    };
    prisma.$transaction = jest.fn((callback) => callback(prisma));
    return prisma;
  }

  function line(id: string, containerId: string, lineNo: number) {
    return {
      id,
      containerId,
      lineNo,
      destinationCode: 'YEG2',
      cartons: 10,
      fbaShipmentId: null,
      referenceNo: null,
      weightKg: null,
      shipmentWarnings: null,
      updatedAt: new Date('2026-07-01T00:00:00Z'),
    };
  }

  const parsedLine = (rowNumber: number) => ({
    rowNumber,
    destinationCode: 'YEG2',
    cartons: 10,
    fbaShipmentId: `FBATESTROW${rowNumber}`,
    referenceNo: null,
    weightKg: 5,
    shipmentWarnings: [
      { code: 'REFERENCE_MISSING', rowNumber, field: 'referenceNo' },
    ],
  });

  it('re-executes the container profile version, then writes nothing on a second run', async () => {
    const lines = [line('l1', 'c1', 4)];
    const prisma = fakePrisma(
      [
        {
          id: 'c1',
          importFileId: 'i1',
          parserSourceKind: 'PROFILE',
          parserProfileVersionId: 'p1',
          importFile: { storedPath: sourcePath, fileSha256: sourceSha },
        },
      ],
      lines,
      [{ id: 'p1', mappingDefinition: { sheet: { name: 'S' } } }],
    );
    const executeProfile = jest
      .fn()
      .mockResolvedValue({ lines: [parsedLine(4)] });
    const deps = {
      prisma,
      storageRoot,
      parseBuiltIn: jest.fn(),
      executeProfile,
    };

    const first = await runShipmentFieldsBackfill(deps, { apply: true });
    expect(executeProfile).toHaveBeenCalledWith(
      sourcePath,
      { sheet: { name: 'S' } },
      expect.stringMatching(/^[a-f0-9]{64}$/u),
    );
    expect(deps.parseBuiltIn).not.toHaveBeenCalled();
    expect(first).toMatchObject({ linesWritten: 1, containersProcessed: 1 });
    expect(lines[0]).toMatchObject({
      fbaShipmentId: 'FBATESTROW4',
      weightKg: '5.000',
      destinationCode: 'YEG2',
      cartons: 10,
      updatedAt: new Date('2026-07-01T00:00:00Z'),
    });

    const second = await runShipmentFieldsBackfill(deps, { apply: true });
    expect(second).toMatchObject({ linesWritten: 0, linesUnchanged: 1 });
  });

  it('reports stable codes instead of guessing', async () => {
    const containers = [
      // Manual container: no parser source to replay.
      {
        id: 'manual',
        importFileId: null,
        parserSourceKind: 'MANUAL',
        parserProfileVersionId: null,
        importFile: null,
      },
      // Profile version gone.
      {
        id: 'no-profile',
        importFileId: 'i2',
        parserSourceKind: 'PROFILE',
        parserProfileVersionId: 'missing',
        importFile: { storedPath: sourcePath, fileSha256: sourceSha },
      },
      // Stored bytes differ from the registered SHA-256.
      {
        id: 'sha',
        importFileId: 'i3',
        parserSourceKind: 'BUILT_IN',
        parserProfileVersionId: null,
        importFile: { storedPath: sourcePath, fileSha256: 'f'.repeat(64) },
      },
      // Stored path escapes the storage root.
      {
        id: 'outside',
        importFileId: 'i4',
        parserSourceKind: 'BUILT_IN',
        parserProfileVersionId: null,
        importFile: { storedPath: '/etc/hostname', fileSha256: sourceSha },
      },
      // Worker failure.
      {
        id: 'parse',
        importFileId: 'i5',
        parserSourceKind: 'BUILT_IN',
        parserProfileVersionId: null,
        importFile: { storedPath: sourcePath, fileSha256: sourceSha },
      },
    ];
    const lines = containers.map((container, index) =>
      line(`l${index}`, container.id, 3),
    );
    const prisma = fakePrisma(containers, lines);
    const report = await runShipmentFieldsBackfill(
      {
        prisma,
        storageRoot,
        parseBuiltIn: jest.fn().mockRejectedValue(new Error('worker down')),
        executeProfile: jest.fn(),
      },
      { apply: true },
    );
    expect(report).toMatchObject({
      containersScanned: 5,
      containersSkipped: 5,
      linesWritten: 0,
      linesSkipped: 5,
      containerSkipReasons: {
        BACKFILL_SOURCE_MANUAL: 1,
        BACKFILL_PROFILE_VERSION_MISSING: 1,
        BACKFILL_SOURCE_SHA_MISMATCH: 1,
        BACKFILL_PARSE_FAILED: 1,
      },
    });
    expect(
      report.containerSkipReasons.BACKFILL_SOURCE_OUTSIDE_STORAGE +
        report.containerSkipReasons.BACKFILL_SOURCE_MISSING,
    ).toBe(1);
    expect(prisma.containerLine.updateMany).not.toHaveBeenCalled();
  });

  it('treats duplicate parsed rows and unknown rows as line mismatches', async () => {
    const lines = [
      line('l1', 'c1', 3),
      line('l2', 'c1', 4),
      line('l3', 'c1', 5),
    ];
    const prisma = fakePrisma(
      [
        {
          id: 'c1',
          importFileId: 'i1',
          parserSourceKind: 'BUILT_IN',
          parserProfileVersionId: null,
          importFile: { storedPath: sourcePath, fileSha256: sourceSha },
        },
      ],
      lines,
    );
    const report = await runShipmentFieldsBackfill(
      {
        prisma,
        storageRoot,
        parseBuiltIn: jest.fn().mockResolvedValue({
          lines: [parsedLine(3), parsedLine(3), parsedLine(4)],
        }),
        executeProfile: jest.fn(),
      },
      { apply: false },
    );
    expect(report).toMatchObject({
      mode: 'dry-run',
      linesPending: 1,
      linesWritten: 0,
      lineSkipReasons: { BACKFILL_LINE_MISMATCH: 2 },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(lines.every((item) => item.fbaShipmentId === null)).toBe(true);
  });
});
