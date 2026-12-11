import { ConflictException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ImportsService } from './imports.service';

interface ImportRecord {
  id: string;
  originalFilename: string;
  storedPath: string;
  fileSha256: string;
  mimeType: string | null;
  fileSizeBytes: bigint | number | string | null;
  format: string;
  importStatus: string;
  parseStatus: string;
  parserVersion: string | null;
  warningCount: number;
  errorCount: number;
  errorMessage: string | null;
  rawMetadata: unknown;
  importedById?: string | null;
  deletedAt?: Date | string | null;
  deletedById?: string | null;
  deleteReason?: string | null;
  containers?: Array<{ id: string; containerNo: string }>;
  createdAt: Date;
  updatedAt: Date;
}

describe('ImportsService', () => {
  const officeActor = {
    id: 'auth-office',
    email: 'office@example.com',
    name: 'Office User',
    roles: ['OFFICE'],
    permissions: ['imports.create', 'imports.parse'],
  };
  const fixturePath = resolve(
    process.cwd(),
    '..',
    '..',
    'samples',
    'unloading-plans',
    'Unloading Plan CSNU8877228.xlsx',
  );

  let storageRoot: string;
  let prisma: any;
  let workerParser: { parseFile: jest.Mock };
  let parserLearningCases: {
    lockImportLearningMutation: jest.Mock;
    assertImportDeletionAllowed: jest.Mock;
  };
  let parserProfileReviews: {
    hasReview: jest.Mock;
    hasCommittedProfileResult: jest.Mock;
    stageIfMatched: jest.Mock;
  };
  let createdImportData:
    | {
        storedPath: string;
        fileSha256: string;
        originalFilename: string;
      }
    | undefined;
  let service: ImportsService;

  beforeEach(async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'p1-03-imports-service-'));
    prisma = {
      $transaction: jest.fn((callback) => callback(prisma)),
      importFile: {
        findUnique: jest.fn(),
        create: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
      container: {
        findMany: jest.fn(),
        create: jest.fn(),
        deleteMany: jest.fn(),
      },
      containerLine: {
        createMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      containerDestination: {
        createMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      correctionFeedback: {
        count: jest.fn(),
        create: jest.fn(),
      },
      generatedFile: {
        count: jest.fn(),
        findMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      loadJob: {
        count: jest.fn(),
      },
      pallet: {
        count: jest.fn(),
        findMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      palletEvent: {
        deleteMany: jest.fn(),
      },
      payContainerContainer: {
        count: jest.fn(),
      },
    };
    workerParser = { parseFile: jest.fn() };
    parserLearningCases = {
      lockImportLearningMutation: jest.fn().mockResolvedValue(undefined),
      assertImportDeletionAllowed: jest.fn().mockResolvedValue(undefined),
    };
    parserProfileReviews = {
      hasReview: jest.fn().mockResolvedValue(false),
      hasCommittedProfileResult: jest.fn().mockResolvedValue(false),
      stageIfMatched: jest.fn().mockResolvedValue(false),
    };
    service = new ImportsService(
      prisma,
      {
        getOrThrow: jest.fn((key: string) => {
          if (key === 'app.storageRoot') {
            return storageRoot;
          }
          throw new Error(`Unexpected config key ${key}`);
        }),
      } as unknown as ConfigService,
      workerParser as never,
      {
        resolve: jest.fn().mockResolvedValue({
          policyVersion: 'pallet-footprint-v1',
          settingsRevision: 'test-policy',
          palletLengthM: '1.0',
          palletWidthM: '1.2',
          lowHeightM: '1.7',
          otherHeightM: '2.2',
          lowHeightCapacityCbm: '2.04',
          otherDestinationCapacityCbm: '2.64',
          yeg1ExtraPallets: 4,
          lowHeightDestinationCodes: [],
          otherDestinationAliases: [],
          destinationAliasVersion: 'test',
        }),
      } as never,
      parserLearningCases as never,
      parserProfileReviews as never,
    );
  });

  it('preserves a real xlsx fixture and writes import metadata', async () => {
    const file = await loadFixtureFile();
    const expectedSha256 = createHash('sha256')
      .update(file.buffer)
      .digest('hex');

    prisma.importFile.findUnique.mockResolvedValue(null);
    prisma.importFile.create.mockImplementation(({ data }) => {
      createdImportData = data as typeof createdImportData;
      return Promise.resolve({
        id: 'import-1',
        ...data,
        createdAt: new Date('2026-06-26T00:00:00.000Z'),
        updatedAt: new Date('2026-06-26T00:00:00.000Z'),
      });
    });

    const response = await service.importFile(file, officeActor);

    expect(response).toMatchObject({
      id: 'import-1',
      originalFilename: 'Unloading Plan CSNU8877228.xlsx',
      fileSha256: expectedSha256,
      format: 'UNKNOWN',
      importStatus: 'UPLOADED',
      parseStatus: 'NOT_PARSED',
      parserVersion: null,
      errorMessage: null,
    });
    expect(createdImportData?.storedPath).toContain(
      join('original_files', expectedSha256),
    );
    await expect(stat(createdImportData!.storedPath)).resolves.toBeDefined();
    await expect(readFile(createdImportData!.storedPath)).resolves.toEqual(
      file.buffer,
    );
    expect(createdImportData).toMatchObject({
      fileSha256: expectedSha256,
      originalFilename: 'Unloading Plan CSNU8877228.xlsx',
      transportFilename: 'Unloading Plan CSNU8877228.xlsx',
      filenameCodecVersion: 'upload-filename-v1',
      filenameReviewCode: null,
      storageBasename: 'Unloading Plan CSNU8877228.xlsx',
      importedById: 'auth-office',
    });
  });

  it('rejects a duplicate SHA-256 before writing another file record', async () => {
    const file = await loadFixtureFile();
    const fileSha256 = createHash('sha256').update(file.buffer).digest('hex');

    prisma.importFile.findUnique.mockResolvedValue({
      id: 'existing-import',
      originalFilename: file.originalname,
      storedPath: join(
        storageRoot,
        'original_files',
        fileSha256,
        file.originalname,
      ),
      fileSha256,
      mimeType: file.mimetype,
      fileSizeBytes: BigInt(file.size),
      format: 'UNKNOWN',
      importStatus: 'UPLOADED',
      parseStatus: 'NOT_PARSED',
      parserVersion: null,
      warningCount: 0,
      errorCount: 0,
      errorMessage: null,
      rawMetadata: null,
      createdAt: new Date('2026-06-26T00:00:00.000Z'),
      updatedAt: new Date('2026-06-26T00:00:00.000Z'),
    } satisfies ImportRecord);

    await expect(service.importFile(file, officeActor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.importFile.create).not.toHaveBeenCalled();
  });

  it('returns an already committed profile result without invoking or replacing parser data', async () => {
    const record = importRecord({
      parseStatus: 'PARSED',
      parserVersion: 'parser-profile-engine-v1',
      storedPath: fixturePath,
    });
    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.container.findMany.mockResolvedValue([]);
    parserProfileReviews.hasCommittedProfileResult.mockResolvedValue(true);

    const result = await service.parse(record.id, officeActor);

    expect(result.importFile.parseStatus).toBe('PARSED');
    expect(workerParser.parseFile).not.toHaveBeenCalled();
    expect(parserProfileReviews.stageIfMatched).not.toHaveBeenCalled();
    expect(prisma.container.deleteMany).not.toHaveBeenCalled();
  });

  it('releases a deleted duplicate SHA-256 before creating a new import', async () => {
    const file = await loadFixtureFile();
    const fileSha256 = createHash('sha256').update(file.buffer).digest('hex');
    const deletedRecord = importRecord({
      id: 'deleted-import',
      originalFilename: file.originalname,
      fileSha256,
      deletedAt: new Date('2026-06-26T01:00:00.000Z'),
      deletedById: 'auth-office',
      deleteReason: 'Wrong customer file',
    });

    prisma.importFile.findUnique.mockResolvedValue(deletedRecord);
    prisma.importFile.update.mockResolvedValue({
      ...deletedRecord,
      fileSha256: `deleted:${deletedRecord.id}:${fileSha256}`,
    });
    prisma.importFile.create.mockImplementation(({ data }) =>
      Promise.resolve({
        id: 'import-2',
        ...data,
        createdAt: new Date('2026-06-26T02:00:00.000Z'),
        updatedAt: new Date('2026-06-26T02:00:00.000Z'),
      }),
    );

    const response = await service.importFile(file, officeActor);

    expect(response).toMatchObject({
      id: 'import-2',
      fileSha256,
      originalFilename: file.originalname,
    });
    expect(prisma.importFile.update).toHaveBeenCalledWith({
      where: { id: deletedRecord.id },
      data: {
        fileSha256: `deleted:${deletedRecord.id}:${fileSha256}`,
      },
    });
    expect(prisma.importFile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fileSha256,
        originalFilename: file.originalname,
      }),
    });
  });

  it('rejects non-xlsx uploads without database writes', async () => {
    const file = {
      originalname: 'not-a-plan.txt',
      mimetype: 'text/plain',
      size: 5,
      buffer: Buffer.from('hello'),
    } as Express.Multer.File;

    await expect(service.importFile(file, officeActor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.importFile.findUnique).not.toHaveBeenCalled();
    expect(prisma.importFile.create).not.toHaveBeenCalled();
  });

  it('soft deletes an unused bad import and writes correction feedback audit', async () => {
    const record = importRecord({
      id: 'import-delete',
      containers: [],
    });
    await writeFile(record.storedPath, 'original bytes');

    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.generatedFile.findMany.mockResolvedValue([]);
    prisma.pallet.findMany.mockResolvedValue([]);
    prisma.loadJob.count.mockResolvedValue(0);
    prisma.payContainerContainer.count.mockResolvedValue(0);
    prisma.importFile.update.mockImplementation(({ data }) =>
      Promise.resolve({
        ...record,
        ...data,
        containers: [],
        updatedAt: new Date('2026-06-26T00:02:00.000Z'),
      }),
    );
    prisma.correctionFeedback.create.mockResolvedValue({
      id: 'correction-delete',
    });

    const result = await service.delete(
      record.id,
      { reason: 'Wrong customer file' },
      officeActor,
    );

    expect(result).toMatchObject({
      id: 'import-delete',
      deletedById: 'auth-office',
      deleteReason: 'Wrong customer file',
    });
    expect(result.deletedAt).toEqual(expect.any(String));
    expect(prisma.container.deleteMany).not.toHaveBeenCalled();
    expect(prisma.importFile.update).toHaveBeenCalledWith({
      where: { id: record.id },
      data: {
        fileSha256: `deleted:${record.id}:${record.fileSha256}`,
        deletedAt: expect.any(Date),
        deletedById: 'auth-office',
        deleteReason: 'Wrong customer file',
      },
      include: expect.any(Object),
    });
    expect(prisma.correctionFeedback.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        correctedById: 'auth-office',
        fieldName: 'deletedAt',
        importFileId: record.id,
        reason: 'Wrong customer file',
        targetType: 'IMPORT_FILE',
      }),
    });
  });

  it('blocks deleting an import that already has business records', async () => {
    const record = importRecord({
      id: 'import-in-use',
      containers: [{ id: 'container-1', containerNo: 'CSNU8877228' }],
    });

    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.generatedFile.findMany.mockResolvedValue([]);
    prisma.pallet.findMany.mockResolvedValue([
      {
        id: 'pallet-1',
        status: 'LOADED',
        loadJobId: null,
        loadedAt: new Date('2026-06-26T00:00:00.000Z'),
        events: [],
      },
    ]);
    prisma.loadJob.count.mockResolvedValue(0);
    prisma.payContainerContainer.count.mockResolvedValue(0);

    await expect(
      service.delete(record.id, { reason: 'Wrong file' }, officeActor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.importFile.update).not.toHaveBeenCalled();
    expect(prisma.container.deleteMany).not.toHaveBeenCalled();
  });

  it('blocks parser-learning imports before any storage cleanup', async () => {
    const record = importRecord({ id: 'import-learning', containers: [] });
    await writeFile(record.storedPath, 'preserved original bytes');
    parserLearningCases.assertImportDeletionAllowed.mockResolvedValue({
      code: 'IMPORT_USED_BY_PARSER_LEARNING',
      message: 'IMPORT_USED_BY_PARSER_LEARNING',
      details: { importFileId: record.id },
    });

    await expect(
      service.delete(record.id, { reason: 'Wrong file' }, officeActor),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'IMPORT_USED_BY_PARSER_LEARNING',
      }),
    });

    await expect(stat(record.storedPath)).resolves.toBeDefined();
    expect(
      parserLearningCases.assertImportDeletionAllowed,
    ).toHaveBeenCalledWith(record.id, officeActor, prisma, false);
    expect(parserLearningCases.lockImportLearningMutation).toHaveBeenCalledWith(
      prisma,
      record.id,
    );
    expect(
      parserLearningCases.lockImportLearningMutation.mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      parserLearningCases.assertImportDeletionAllowed.mock
        .invocationCallOrder[0],
    );
    expect(prisma.importFile.findUnique).not.toHaveBeenCalled();
    expect(prisma.importFile.update).not.toHaveBeenCalled();
  });

  it('calls the worker parser for a stored real fixture and persists parsed rows', async () => {
    const file = await loadFixtureFile();
    const storedPath = join(storageRoot, 'Unloading Plan CSNU8877228.xlsx');
    await writeFile(storedPath, file.buffer);
    const record = importRecord({
      id: 'import-parse',
      originalFilename: file.originalname,
      storedPath,
      fileSha256: createHash('sha256').update(file.buffer).digest('hex'),
    });
    const containers: any[] = [];
    const lines: any[] = [];
    const destinations: any[] = [];

    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.importFile.update.mockImplementation(({ data }) => {
      Object.assign(record, data, {
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      });
      return Promise.resolve(record);
    });
    prisma.container.findMany.mockImplementation(({ where, include }) => {
      const found = containers.filter(
        (container) => container.importFileId === where.importFileId,
      );
      if (!include) {
        return Promise.resolve(
          found.map((container) => ({ id: container.id })),
        );
      }

      return Promise.resolve(
        found.map((container) => ({
          ...container,
          lines: lines.filter((line) => line.containerId === container.id),
          destinations: destinations.filter(
            (destination) => destination.containerId === container.id,
          ),
        })),
      );
    });
    prisma.container.create.mockImplementation(({ data }) => {
      const container = {
        id: 'container-1',
        ...data,
        createdAt: new Date('2026-06-26T00:01:00.000Z'),
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      };
      containers.push(container);
      return Promise.resolve(container);
    });
    prisma.containerLine.createMany.mockImplementation(({ data }) => {
      lines.push(
        ...data.map((line, index) => ({
          id: `line-${index + 1}`,
          ...line,
          createdAt: new Date('2026-06-26T00:01:00.000Z'),
          updatedAt: new Date('2026-06-26T00:01:00.000Z'),
        })),
      );
      return Promise.resolve({ count: data.length });
    });
    prisma.containerDestination.createMany.mockImplementation(({ data }) => {
      destinations.push(
        ...data.map((destination, index) => ({
          id: `destination-${index + 1}`,
          ...destination,
          createdAt: new Date('2026-06-26T00:01:00.000Z'),
          updatedAt: new Date('2026-06-26T00:01:00.000Z'),
        })),
      );
      return Promise.resolve({ count: data.length });
    });
    workerParser.parseFile.mockResolvedValue({
      task_status: 'SUCCESS',
      source_file: storedPath,
      sha256: record.fileSha256,
      detection: { format_type: 'UNLOADING_PLAN_CN' },
      parsed_result: {
        containerNo: 'CSNU8877228',
        formatType: 'UNLOADING_PLAN_CN',
        parserVersion: 'unloading-plan-cn-v1',
        lines: [
          {
            rowNumber: 2,
            destinationCode: 'YYZ',
            packageType: 'CARTON',
            deliveryMethod: 'LTL',
            cartons: 12,
            volumeCbm: 1.25,
            raw_json: { 仓库代码: 'YYZ', 件数: 12 },
          },
        ],
        destinationSummaries: [
          {
            destinationCode: 'YYZ',
            packageType: 'CARTON',
            totalCartons: 12,
            totalVolumeCbm: 1.25,
            lineCount: 1,
          },
        ],
        warnings: [],
        errors: [],
        rawMetadata: { matchedSheet: 'Sheet1' },
      },
      pallet_result: {
        plans: [
          {
            destinationCode: 'YYZ',
            destinationType: 'UNKNOWN',
            packageType: 'CARTON',
            ruleCode: 'ADDRESS_CARTON_VOLUME_1_8',
            calculationBasisCbm: 1.8,
            roundingMode: 'CEIL',
            totalCartons: 12,
            totalVolumeCbm: 1.25,
            calculatedPallets: 1,
            manualPallets: null,
            finalPallets: 1,
            warnings: [],
          },
        ],
        warnings: [{ code: 'NEED_CONFIRM_DESTINATION_TYPE', message: 'Check' }],
        errors: [],
      },
      warnings: [{ code: 'NEED_CONFIRM_DESTINATION_TYPE', message: 'Check' }],
      errors: [],
      exception: null,
    });

    const result = await service.parse(record.id, officeActor);

    expect(workerParser.parseFile).toHaveBeenCalledWith(
      storedPath,
      expect.objectContaining({
        policyVersion: 'pallet-footprint-v1',
        palletLengthM: '1.0',
        palletWidthM: '1.2',
      }),
      // FILE-UPLOAD-03: the container rule reads the original upload name.
      record.originalFilename,
    );
    expect(result.importFile).toMatchObject({
      id: record.id,
      parseStatus: 'WARNING',
      parserVersion: 'unloading-plan-cn-v1',
      warningCount: 1,
      errorCount: 0,
    });
    expect(result.containers).toHaveLength(1);
    expect(result.containers[0]).toMatchObject({
      containerNo: 'CSNU8877228',
      sourceFormat: 'UNLOADING_PLAN_CN',
      parserVersion: 'unloading-plan-cn-v1',
      status: 'PARSED',
    });
    expect(result.containers[0].lines).toHaveLength(1);
    expect(result.containers[0].destinations).toMatchObject([
      {
        destinationCode: 'YYZ',
        packageType: 'CARTON',
        cartons: 12,
        calculatedPallets: 1,
        finalPallets: 1,
        palletRuleCode: 'ADDRESS_CARTON_VOLUME_1_8',
        calculationBasisCbm: '1.800',
        roundingMode: 'CEIL',
      },
    ]);
    expect(destinations[0]).toMatchObject({
      packageType: 'CARTON',
      palletRuleCode: 'ADDRESS_CARTON_VOLUME_1_8',
      calculationBasisCbm: '1.800',
      roundingMode: 'CEIL',
    });
  });

  it('matches courier summaries with missing package type to carton pallet plans', async () => {
    const storedPath = join(storageRoot, 'ups-courier-rules.xlsx');
    await writeFile(storedPath, 'xlsx bytes');
    const record = importRecord({
      id: 'import-ups-courier',
      originalFilename: 'ups-courier-rules.xlsx',
      storedPath,
      fileSha256: 'ups-courier-sha256',
    });
    const containers: any[] = [];
    const lines: any[] = [];
    const destinations: any[] = [];

    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.importFile.update.mockImplementation(({ data }) => {
      Object.assign(record, data, {
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      });
      return Promise.resolve(record);
    });
    prisma.container.findMany.mockImplementation(({ where, include }) => {
      const found = containers.filter(
        (container) => container.importFileId === where.importFileId,
      );
      if (!include) {
        return Promise.resolve(
          found.map((container) => ({ id: container.id })),
        );
      }

      return Promise.resolve(
        found.map((container) => ({
          ...container,
          lines: lines.filter((line) => line.containerId === container.id),
          destinations: destinations.filter(
            (destination) => destination.containerId === container.id,
          ),
        })),
      );
    });
    prisma.container.create.mockImplementation(({ data }) => {
      const container = {
        id: 'container-ups',
        ...data,
        createdAt: new Date('2026-06-26T00:01:00.000Z'),
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      };
      containers.push(container);
      return Promise.resolve(container);
    });
    prisma.containerLine.createMany.mockImplementation(({ data }) => {
      lines.push(
        ...data.map((line, index) => ({
          id: `line-${index + 1}`,
          ...line,
          createdAt: new Date('2026-06-26T00:01:00.000Z'),
          updatedAt: new Date('2026-06-26T00:01:00.000Z'),
        })),
      );
      return Promise.resolve({ count: data.length });
    });
    prisma.containerDestination.createMany.mockImplementation(({ data }) => {
      destinations.push(
        ...data.map((destination, index) => ({
          id: `destination-${index + 1}`,
          ...destination,
          createdAt: new Date('2026-06-26T00:01:00.000Z'),
          updatedAt: new Date('2026-06-26T00:01:00.000Z'),
        })),
      );
      return Promise.resolve({ count: data.length });
    });
    workerParser.parseFile.mockResolvedValue({
      task_status: 'SUCCESS',
      source_file: storedPath,
      sha256: record.fileSha256,
      detection: { format_type: 'UNLOADING_PLAN_CN' },
      parsed_result: {
        containerNo: 'UPSU1234567',
        formatType: 'UNLOADING_PLAN_CN',
        parserVersion: 'unloading-plan-cn-v1',
        lines: [
          {
            rowNumber: 2,
            destinationCode: 'UPS',
            packageType: null,
            deliveryMethod: '快递派送',
            cartons: 57,
            volumeCbm: 5.4,
            raw_json: { 仓库代码: 'UPS', 件数: 57, 体积: 5.4 },
          },
        ],
        destinationSummaries: [
          {
            destinationCode: 'UPS',
            packageType: null,
            totalCartons: 57,
            totalVolumeCbm: 5.4,
            lineCount: 1,
          },
        ],
        warnings: [],
        errors: [],
        rawMetadata: { matchedSheet: 'Sheet1' },
      },
      pallet_result: {
        plans: [
          {
            destinationCode: 'UPS',
            destinationType: 'PARCEL_PRIVATE',
            packageType: 'CARTON',
            ruleCode: 'ADDRESS_CARTON_VOLUME_1_8',
            calculationBasisCbm: 1.8,
            roundingMode: 'CEIL',
            totalCartons: 57,
            totalVolumeCbm: 5.4,
            calculatedPallets: 3,
            manualPallets: null,
            finalPallets: 3,
            warnings: [],
          },
        ],
        warnings: [],
        errors: [],
      },
      warnings: [],
      errors: [],
      exception: null,
    });

    const result = await service.parse(record.id, officeActor);

    expect(result.containers[0].destinations).toMatchObject([
      {
        destinationCode: 'UPS',
        destinationType: 'PARCEL_PRIVATE',
        packageType: 'CARTON',
        cartons: 57,
        calculatedPallets: 3,
        finalPallets: 3,
        palletRuleCode: 'ADDRESS_CARTON_VOLUME_1_8',
        calculationBasisCbm: '1.800',
        roundingMode: 'CEIL',
      },
    ]);
    expect(destinations).toHaveLength(1);
    expect(destinations[0]).toMatchObject({
      destinationCode: 'UPS',
      packageType: 'CARTON',
      calculatedPallets: 3,
      finalPallets: 3,
    });
  });

  it('rejects worker payloads that omit pallet plans for destination summaries with goods', async () => {
    const storedPath = join(storageRoot, 'missing-pallet-plan.xlsx');
    await writeFile(storedPath, 'xlsx bytes');
    const record = importRecord({
      id: 'import-missing-plan',
      originalFilename: 'missing-pallet-plan.xlsx',
      storedPath,
      fileSha256: 'missing-plan-sha256',
    });
    const containers: any[] = [];
    const destinations: any[] = [];

    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.importFile.update.mockImplementation(({ data }) => {
      Object.assign(record, data, {
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      });
      return Promise.resolve(record);
    });
    prisma.container.findMany.mockImplementation(({ where, include }) => {
      const found = containers.filter(
        (container) => container.importFileId === where.importFileId,
      );
      if (!include) {
        return Promise.resolve(
          found.map((container) => ({ id: container.id })),
        );
      }

      return Promise.resolve(
        found.map((container) => ({
          ...container,
          lines: [],
          destinations: destinations.filter(
            (destination) => destination.containerId === container.id,
          ),
        })),
      );
    });
    workerParser.parseFile.mockResolvedValue({
      task_status: 'SUCCESS',
      source_file: storedPath,
      sha256: record.fileSha256,
      detection: { format_type: 'UNLOADING_PLAN_CN' },
      parsed_result: {
        containerNo: 'MISS1234567',
        formatType: 'UNLOADING_PLAN_CN',
        parserVersion: 'unloading-plan-cn-v1',
        lines: [],
        destinationSummaries: [
          {
            destinationCode: 'YYC4',
            packageType: null,
            totalCartons: 10,
            totalVolumeCbm: 3.4,
            lineCount: 1,
          },
        ],
        warnings: [],
        errors: [],
        rawMetadata: { matchedSheet: 'Sheet1' },
      },
      pallet_result: {
        plans: [],
        warnings: [],
        errors: [],
      },
      warnings: [],
      errors: [],
      exception: null,
    });

    const result = await service.parse(record.id, officeActor);

    expect(result.importFile).toMatchObject({
      id: record.id,
      parseStatus: 'ERROR',
      errorCount: 1,
      errorMessage:
        'Worker returned a destination summary with goods but no matching pallet plan.',
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: 'MISSING_PALLET_PLAN',
        destinationCode: 'YYC4',
      }),
    ]);
    expect(result.containers).toEqual([]);
    expect(prisma.container.create).not.toHaveBeenCalled();
    expect(prisma.containerDestination.createMany).not.toHaveBeenCalled();
  });

  it('rejects worker payloads that calculate zero pallets for cartons with volume', async () => {
    const storedPath = join(storageRoot, 'zero-pallet-plan.xlsx');
    await writeFile(storedPath, 'xlsx bytes');
    const record = importRecord({
      id: 'import-zero-plan',
      originalFilename: 'zero-pallet-plan.xlsx',
      storedPath,
      fileSha256: 'zero-plan-sha256',
    });
    const containers: any[] = [];

    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.importFile.update.mockImplementation(({ data }) => {
      Object.assign(record, data, {
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      });
      return Promise.resolve(record);
    });
    prisma.container.findMany.mockImplementation(({ where, include }) => {
      const found = containers.filter(
        (container) => container.importFileId === where.importFileId,
      );
      if (!include) {
        return Promise.resolve(
          found.map((container) => ({ id: container.id })),
        );
      }
      return Promise.resolve(found);
    });
    workerParser.parseFile.mockResolvedValue({
      task_status: 'SUCCESS',
      source_file: storedPath,
      sha256: record.fileSha256,
      detection: { format_type: 'UNLOADING_PLAN_CN' },
      parsed_result: {
        containerNo: 'ZERO1234567',
        formatType: 'UNLOADING_PLAN_CN',
        parserVersion: 'unloading-plan-cn-v1',
        lines: [],
        destinationSummaries: [
          {
            destinationCode: 'UPS',
            packageType: 'CARTON',
            totalCartons: 57,
            totalVolumeCbm: 5.4,
            lineCount: 1,
          },
        ],
        warnings: [],
        errors: [],
        rawMetadata: { matchedSheet: 'Sheet1' },
      },
      pallet_result: {
        plans: [
          {
            destinationCode: 'UPS',
            destinationType: 'PARCEL_PRIVATE',
            packageType: 'CARTON',
            ruleCode: 'ADDRESS_CARTON_VOLUME_1_8',
            calculationBasisCbm: 1.8,
            roundingMode: 'CEIL',
            totalCartons: 57,
            totalVolumeCbm: 5.4,
            calculatedPallets: 0,
            manualPallets: null,
            finalPallets: 0,
            warnings: [],
          },
        ],
        warnings: [],
        errors: [],
      },
      warnings: [],
      errors: [],
      exception: null,
    });

    const result = await service.parse(record.id, officeActor);

    expect(result.importFile).toMatchObject({
      id: record.id,
      parseStatus: 'ERROR',
      errorCount: 1,
      errorMessage:
        'Worker returned zero calculated pallets for a destination with cartons and volume.',
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: 'INVALID_ZERO_CALCULATED_PALLETS',
        destinationCode: 'UPS',
      }),
    ]);
    expect(result.containers).toEqual([]);
    expect(prisma.container.create).not.toHaveBeenCalled();
    expect(prisma.containerDestination.createMany).not.toHaveBeenCalled();
  });

  it('persists mixed private address package rule buckets without collapsing them', async () => {
    const storedPath = join(storageRoot, 'mixed-package-rules.xlsx');
    await writeFile(storedPath, 'xlsx bytes');
    const record = importRecord({
      id: 'import-mixed-packages',
      originalFilename: 'mixed-package-rules.xlsx',
      storedPath,
      fileSha256: 'mixed-package-sha256',
    });
    const containers: any[] = [];
    const lines: any[] = [];
    const destinations: any[] = [];

    prisma.importFile.findUnique.mockResolvedValue(record);
    prisma.importFile.update.mockImplementation(({ data }) => {
      Object.assign(record, data, {
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      });
      return Promise.resolve(record);
    });
    prisma.container.findMany.mockImplementation(({ where, include }) => {
      const found = containers.filter(
        (container) => container.importFileId === where.importFileId,
      );
      if (!include) {
        return Promise.resolve(
          found.map((container) => ({ id: container.id })),
        );
      }

      return Promise.resolve(
        found.map((container) => ({
          ...container,
          lines: lines.filter((line) => line.containerId === container.id),
          destinations: destinations.filter(
            (destination) => destination.containerId === container.id,
          ),
        })),
      );
    });
    prisma.container.create.mockImplementation(({ data }) => {
      const container = {
        id: 'container-1',
        ...data,
        createdAt: new Date('2026-06-26T00:01:00.000Z'),
        updatedAt: new Date('2026-06-26T00:01:00.000Z'),
      };
      containers.push(container);
      return Promise.resolve(container);
    });
    prisma.containerLine.createMany.mockImplementation(({ data }) => {
      lines.push(
        ...data.map((line, index) => ({
          id: `line-${index + 1}`,
          ...line,
          createdAt: new Date('2026-06-26T00:01:00.000Z'),
          updatedAt: new Date('2026-06-26T00:01:00.000Z'),
        })),
      );
      return Promise.resolve({ count: data.length });
    });
    prisma.containerDestination.createMany.mockImplementation(({ data }) => {
      destinations.push(
        ...data.map((destination, index) => ({
          id: `destination-${index + 1}`,
          ...destination,
          createdAt: new Date('2026-06-26T00:01:00.000Z'),
          updatedAt: new Date('2026-06-26T00:01:00.000Z'),
        })),
      );
      return Promise.resolve({ count: data.length });
    });
    workerParser.parseFile.mockResolvedValue({
      task_status: 'WARNING',
      source_file: storedPath,
      sha256: record.fileSha256,
      detection: { format_type: 'UNLOADING_PLAN_CN' },
      parsed_result: {
        containerNo: 'TSTU1234567',
        formatType: 'UNLOADING_PLAN_CN',
        parserVersion: 'unloading-plan-cn-v1',
        lines: [
          {
            rowNumber: 2,
            destinationCode: 'Private Address / ADDR-MIXED',
            packageType: 'CARTON',
            deliveryMethod: 'LTL',
            cartons: 10,
            volumeCbm: 3.59,
            raw_json: { 仓库代码: 'Private Address', 件数: 10 },
          },
          {
            rowNumber: 3,
            destinationCode: 'Private Address / ADDR-MIXED',
            packageType: 'WOODEN_CRATE',
            deliveryMethod: 'LTL',
            cartons: 7,
            volumeCbm: 0.1,
            raw_json: { 仓库代码: 'Private Address', 件数: 7 },
          },
          {
            rowNumber: 4,
            destinationCode: 'Private Address / ADDR-UNKNOWN',
            packageType: 'CARTON',
            deliveryMethod: 'LTL',
            cartons: 10,
            volumeCbm: 3.61,
            raw_json: { 仓库代码: 'Private Address', 件数: 10 },
          },
        ],
        destinationSummaries: [
          {
            destinationCode: 'Private Address / ADDR-MIXED',
            packageType: 'CARTON',
            totalCartons: 10,
            totalVolumeCbm: 3.59,
            lineCount: 1,
          },
          {
            destinationCode: 'Private Address / ADDR-MIXED',
            packageType: 'WOODEN_CRATE',
            totalCartons: 7,
            totalVolumeCbm: 0.1,
            lineCount: 1,
          },
          {
            destinationCode: 'Private Address / ADDR-UNKNOWN',
            packageType: 'CARTON',
            totalCartons: 10,
            totalVolumeCbm: 3.61,
            lineCount: 1,
          },
        ],
        warnings: [],
        errors: [],
        rawMetadata: { matchedSheet: 'Sheet1' },
      },
      pallet_result: {
        plans: [
          {
            destinationCode: 'Private Address / ADDR-MIXED',
            destinationType: 'PARCEL_PRIVATE',
            packageType: 'CARTON',
            ruleCode: 'ADDRESS_CARTON_VOLUME_1_8',
            calculationBasisCbm: 1.8,
            roundingMode: 'CEIL',
            totalCartons: 10,
            totalVolumeCbm: 3.59,
            calculatedPallets: 2,
            manualPallets: null,
            finalPallets: 2,
            warnings: [],
          },
          {
            destinationCode: 'Private Address / ADDR-MIXED',
            destinationType: 'PARCEL_PRIVATE',
            packageType: 'WOODEN_CRATE',
            ruleCode: 'ADDRESS_WOODEN_CRATE_PIECE_COUNT',
            calculationBasisCbm: null,
            roundingMode: 'PIECE_COUNT',
            totalCartons: 7,
            totalVolumeCbm: 0.1,
            calculatedPallets: 7,
            manualPallets: null,
            finalPallets: 7,
            warnings: [],
          },
          {
            destinationCode: 'Private Address / ADDR-UNKNOWN',
            destinationType: 'PARCEL_PRIVATE',
            packageType: 'CARTON',
            ruleCode: 'ADDRESS_CARTON_VOLUME_1_8',
            calculationBasisCbm: 1.8,
            roundingMode: 'CEIL',
            totalCartons: 10,
            totalVolumeCbm: 3.61,
            calculatedPallets: 3,
            manualPallets: null,
            finalPallets: 3,
            warnings: [],
          },
        ],
        warnings: [],
        errors: [],
      },
      warnings: [],
      errors: [],
      exception: null,
    });

    const result = await service.parse(record.id, officeActor);

    expect(result.containers[0].destinations).toMatchObject([
      {
        destinationCode: 'Private Address / ADDR-MIXED',
        packageType: 'CARTON',
        cartons: 10,
        calculatedPallets: 2,
        finalPallets: 2,
        palletRuleCode: 'ADDRESS_CARTON_VOLUME_1_8',
        calculationBasisCbm: '1.800',
        roundingMode: 'CEIL',
      },
      {
        destinationCode: 'Private Address / ADDR-MIXED',
        packageType: 'WOODEN_CRATE',
        cartons: 7,
        calculatedPallets: 7,
        finalPallets: 7,
        palletRuleCode: 'ADDRESS_WOODEN_CRATE_PIECE_COUNT',
        calculationBasisCbm: null,
        roundingMode: 'PIECE_COUNT',
      },
      {
        destinationCode: 'Private Address / ADDR-UNKNOWN',
        packageType: 'CARTON',
        cartons: 10,
        calculatedPallets: 3,
        finalPallets: 3,
        palletRuleCode: 'ADDRESS_CARTON_VOLUME_1_8',
        calculationBasisCbm: '1.800',
        roundingMode: 'CEIL',
      },
    ]);
    expect(destinations).toHaveLength(3);
    expect(
      destinations.map((destination) => [
        destination.destinationCode,
        destination.packageType,
        destination.finalPallets,
      ]),
    ).toEqual([
      ['Private Address / ADDR-MIXED', 'CARTON', 2],
      ['Private Address / ADDR-MIXED', 'WOODEN_CRATE', 7],
      ['Private Address / ADDR-UNKNOWN', 'CARTON', 3],
    ]);
  });

  async function loadFixtureFile(): Promise<Express.Multer.File> {
    const buffer = await readFile(fixturePath);

    return {
      originalname: 'Unloading Plan CSNU8877228.xlsx',
      mimetype:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: buffer.length,
      buffer,
    } as Express.Multer.File;
  }

  function importRecord(overrides: Partial<ImportRecord>): ImportRecord {
    return {
      id: 'import-1',
      originalFilename: 'Unloading Plan CSNU8877228.xlsx',
      storedPath: join(storageRoot, 'original.xlsx'),
      fileSha256: 'sha256',
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileSizeBytes: BigInt(100),
      format: 'UNKNOWN',
      importStatus: 'UPLOADED',
      parseStatus: 'NOT_PARSED',
      parserVersion: null,
      warningCount: 0,
      errorCount: 0,
      errorMessage: null,
      rawMetadata: null,
      importedById: null,
      deletedAt: null,
      deletedById: null,
      deleteReason: null,
      createdAt: new Date('2026-06-26T00:00:00.000Z'),
      updatedAt: new Date('2026-06-26T00:00:00.000Z'),
      ...overrides,
    };
  }
});
