import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PalletPolicyResolver } from './pallet-policy.resolver';
import { SettingsService } from './settings.service';

describe('SettingsService', () => {
  it('returns default operational settings when no overrides exist', async () => {
    const prisma = createPrismaMock();
    const service = createService(prisma);

    const settings = await service.getOperationalSettings();

    expect(settings.fields).toHaveLength(17);
    // WEB-OPS-13: deliveryPhase is read by no code, so it is a fixed read-only value.
    expect(
      settings.fields.find((field) => field.key === 'deliveryPhase'),
    ).toMatchObject({
      value: 'Production',
      editable: false,
      readOnlyReason: 'SYSTEM_FIXED',
    });
    expect(
      settings.fields.find((field) => field.key === 'labelWidthMm'),
    ).toMatchObject({
      value: '150',
      editable: false,
    });
    expect(
      settings.fields.find((field) => field.key === 'labelHeightMm'),
    ).toMatchObject({
      value: '100',
      editable: false,
    });
    expect(
      settings.fields.find(
        (field) => field.key === 'unloadingWageOceanContainerRateCad',
      ),
    ).toMatchObject({
      value: '300',
      editable: true,
    });
    expect(
      settings.fields.find(
        (field) => field.key === 'unloadingWageUsToCanadaTransferRateCad',
      ),
    ).toMatchObject({
      value: '360',
      editable: true,
    });
    expect(settings.updatedAt).toBeNull();
    expect(await service.getPalletPolicy()).toMatchObject({
      palletLengthM: '1.0',
      palletWidthM: '1.2',
      lowHeightCapacityCbm: '2.04',
      otherDestinationCapacityCbm: '2.64',
      yeg1ExtraPallets: 4,
      otherDestinationAliases: expect.arrayContaining([
        'PURLATOR',
        'GOODCANG',
        'PRIVATE ADDRESS',
        'BUSINESS',
        '私人地址',
        '商業地址',
      ]),
    });
  });

  it('persists updated settings with the current actor id', async () => {
    const prisma = createPrismaMock();
    const service = createService(prisma);

    // WEB-OPS-13: deliveryPhase/qrTargetSizeMm are read-only now; the wage
    // rates are two of the four settings the backend reads at runtime.
    const response = await service.updateOperationalSettings(
      {
        values: {
          unloadingWageOceanContainerRateCad: '320',
          unloadingWageUsToCanadaTransferRateCad: '380',
        },
      },
      actor(),
    );

    expect(prisma.operationalSetting.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.operationalSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: 'unloadingWageOceanContainerRateCad' },
        update: objectContainingRecord({ updatedById: 'admin-user' }),
        create: objectContainingRecord({ value: '320' }),
      }),
    );
    expect(response.audit).toEqual({
      actorUserId: 'admin-user',
      action: 'settings.update',
      changedKeys: [
        'unloadingWageOceanContainerRateCad',
        'unloadingWageUsToCanadaTransferRateCad',
      ],
    });
    expect(response.palletPolicy).toMatchObject({
      palletLengthM: '1.0',
      palletWidthM: '1.2',
      lowHeightCapacityCbm: '2.04',
      otherDestinationCapacityCbm: '2.64',
    });
  });

  it('rejects unknown setting keys', async () => {
    const service = createService(createPrismaMock());

    await expect(
      service.updateOperationalSettings(
        { values: { unsupported: 'value' } },
        actor(),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects invalid number values', async () => {
    const service = createService(createPrismaMock());

    // WEB-OPS-13: qrTargetSizeMm is fixed at 25 now; use an editable rate.
    await expect(
      service.updateOperationalSettings(
        { values: { unloadingWageOceanContainerRateCad: 'too wide' } },
        actor(),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SETTING_VALUE_INVALID' }),
    });
  });

  it('rejects attempts to edit fixed label dimensions', async () => {
    const service = createService(createPrismaMock());

    await expect(
      service.updateOperationalSettings(
        { values: { labelWidthMm: '160' } },
        actor(),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('only settings the backend reads are editable (WEB-OPS-13)', () => {
    const originalOperationalTimeZone = process.env.OPERATIONAL_TIME_ZONE;

    afterEach(() => {
      if (originalOperationalTimeZone === undefined) {
        delete process.env.OPERATIONAL_TIME_ZONE;
      } else {
        process.env.OPERATIONAL_TIME_ZONE = originalOperationalTimeZone;
      }
    });

    it('shows the deployment time zone in effect, not the stored value', async () => {
      process.env.OPERATIONAL_TIME_ZONE = 'America/Vancouver';
      const service = createService(
        createPrismaMock([
          storedSetting('operationalTimeZone', 'America/Edmonton'),
          storedSetting('deliveryPhase', 'P2 Office'),
          storedSetting('siteName', 'Old site name'),
          storedSetting('qrTargetSizeMm', '30'),
        ]),
      );

      const settings = await service.getOperationalSettings();

      expect(
        settings.fields.find((field) => field.key === 'operationalTimeZone'),
      ).toMatchObject({
        editable: false,
        options: [{ value: 'America/Vancouver' }],
        readOnlyReason: 'DEPLOYMENT_CONFIG',
        updatedAt: null,
        updatedById: null,
        value: 'America/Vancouver',
      });
      expect(
        settings.fields.find((field) => field.key === 'deliveryPhase'),
      ).toMatchObject({
        editable: false,
        options: [{ value: 'Production' }],
        value: 'Production',
      });
      expect(
        settings.fields.find((field) => field.key === 'siteName'),
      ).toMatchObject({ editable: false, value: 'Bestar Warehouse Office' });
      expect(
        settings.fields.find((field) => field.key === 'qrTargetSizeMm'),
      ).toMatchObject({ editable: false, value: '25' });
      expect(settings.updatedAt).toBeNull();
    });

    it('returns exactly four editable settings and the effective read-only values', async () => {
      delete process.env.OPERATIONAL_TIME_ZONE;
      const settings =
        await createService(createPrismaMock()).getOperationalSettings();
      const byKey = new Map(settings.fields.map((field) => [field.key, field]));

      expect(
        settings.fields
          .filter((field) => field.editable)
          .map((field) => field.key)
          .sort(),
      ).toEqual([
        'palletLengthM',
        'palletWidthM',
        'unloadingWageOceanContainerRateCad',
        'unloadingWageUsToCanadaTransferRateCad',
      ]);
      for (const field of settings.fields.filter((item) => item.editable)) {
        expect(field.readOnlyReason).toBeNull();
      }
      const expectedReadOnly: Record<string, [string, string]> = {
        operationalTimeZone: ['America/Edmonton', 'DEPLOYMENT_CONFIG'],
        qrTargetSizeMm: ['25', 'SYSTEM_FIXED'],
        duplicateImportPolicy: ['block', 'SYSTEM_FIXED'],
        manualCorrectionPolicy: ['audit_required', 'SYSTEM_FIXED'],
        inventorySource: ['backend_state', 'SYSTEM_FIXED'],
        runtimeMode: ['docker_compose', 'SYSTEM_FIXED'],
        reportTemplateName: ['Company Excel template', 'SYSTEM_FIXED'],
        backupPolicy: [
          'Daily PostgreSQL backup before schema migrations.',
          'SYSTEM_FIXED',
        ],
        storagePolicy: [
          'Persistent upload, report, and label file storage.',
          'SYSTEM_FIXED',
        ],
        siteName: ['Bestar Warehouse Office', 'SYSTEM_FIXED'],
        deliveryPhase: ['Production', 'SYSTEM_FIXED'],
        labelWidthMm: ['150', 'SYSTEM_FIXED'],
        labelHeightMm: ['100', 'SYSTEM_FIXED'],
      };
      expect(Object.keys(expectedReadOnly)).toHaveLength(13);
      for (const [key, [value, reason]] of Object.entries(expectedReadOnly)) {
        const field = byKey.get(key);
        expect({ key, ...field }).toMatchObject({
          key,
          editable: false,
          readOnlyReason: reason,
          value,
        });
        if (field?.inputType === 'select') {
          expect(field.options?.map((option) => option.value)).toEqual([value]);
        }
      }
    });

    it('rejects a read-only key without writing anything', async () => {
      const prisma = createPrismaMock();
      const service = createService(prisma);

      await expect(
        service.updateOperationalSettings(
          { values: { siteName: 'Bestar CCA' } },
          actor(),
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SETTING_NOT_EDITABLE' }),
      });
      expect(prisma.operationalSetting.upsert).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each(['operationalTimeZone', 'deliveryPhase', 'qrTargetSizeMm'])(
      'rejects a mixed request with read-only %s as a whole',
      async (readOnlyKey) => {
        const prisma = createPrismaMock();
        const service = createService(prisma);

        await expect(
          service.updateOperationalSettings(
            {
              values: {
                palletLengthM: 'not-a-number',
                unloadingWageOceanContainerRateCad: '320',
                [readOnlyKey]: 'America/Edmonton',
              },
            },
            actor(),
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'SETTING_NOT_EDITABLE' }),
        });
        expect(prisma.operationalSetting.upsert).not.toHaveBeenCalled();
      },
    );
  });

  it.each([
    ['blank', ''],
    ['non-numeric', 'not-a-number'],
    ['zero', '0'],
    ['negative', '-1'],
    ['NaN', 'NaN'],
    ['Infinity', 'Infinity'],
    ['below the physical range', '0.099'],
    ['above the physical range', '3.001'],
    ['more than three decimal places', '1.0000'],
    ['non-string', 1.2],
  ])(
    'rejects %s pallet dimensions with the stable error code',
    async (_, value) => {
      const service = createService(createPrismaMock());

      await expect(
        service.updateOperationalSettings(
          { values: { palletLengthM: value } } as never,
          actor(),
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'PALLET_DIMENSION_INVALID' }),
      });
    },
  );

  it.each(['lowHeightM', 'otherHeightM', 'yeg1ExtraPallets'])(
    'does not expose fixed policy metadata as editable setting %s',
    async (key) => {
      const service = createService(createPrismaMock());

      await expect(
        service.updateOperationalSettings(
          { values: { [key]: '9.9' } },
          actor(),
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'UNKNOWN_SETTING_KEY' }),
      });
    },
  );

  it('validates pallet dimensions atomically and changes the policy revision', async () => {
    const prisma = createPrismaMock();
    const service = createService(prisma);
    const before = await service.getPalletPolicy();

    await service.updateOperationalSettings(
      { values: { palletLengthM: '1.1', palletWidthM: '1.2' } },
      actor(),
    );
    const after = await service.getPalletPolicy();
    expect(after).toMatchObject({
      palletLengthM: '1.1',
      palletWidthM: '1.2',
      lowHeightCapacityCbm: '2.244',
      otherDestinationCapacityCbm: '2.904',
    });
    expect(after.settingsRevision).not.toBe(before.settingsRevision);

    await expect(
      service.updateOperationalSettings(
        { values: { palletWidthM: '1.3', palletLengthM: '0' } },
        actor(),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PALLET_DIMENSION_INVALID' }),
    });
    expect(prisma.operationalSetting.upsert).toHaveBeenCalledTimes(2);
    expect((await service.getPalletPolicy()).palletWidthM).toBe('1.2');
  });
});

function createService(
  prisma: ReturnType<typeof createPrismaMock>,
): SettingsService {
  const prismaService = asPrismaService(prisma);
  return new SettingsService(
    prismaService,
    new PalletPolicyResolver(prismaService),
  );
}

function createPrismaMock(initialRecords: SettingRecord[] = []) {
  const records: SettingRecord[] = [...initialRecords];

  const operationalSetting = {
    findMany: jest.fn((): Promise<SettingRecord[]> => Promise.resolve(records)),
    upsert: jest.fn((args: UpsertArgs): Promise<SettingRecord> => {
      const existing = records.find((record) => record.key === args.where.key);
      const now = new Date('2026-07-01T12:00:00.000Z');
      if (existing) {
        existing.value = args.update.value;
        existing.updatedById = args.update.updatedById;
        existing.updatedAt = now;
        return Promise.resolve(existing);
      }
      const created = {
        key: args.create.key,
        value: args.create.value,
        updatedById: args.create.updatedById,
        updatedAt: now,
      };
      records.push(created);
      return Promise.resolve(created);
    }),
  };

  return {
    operationalSetting,
    $transaction: jest.fn(
      (operations: Array<Promise<unknown>>): Promise<unknown[]> =>
        Promise.all(operations),
    ),
  };
}

function storedSetting(key: string, value: string): SettingRecord {
  return {
    key,
    value,
    updatedById: 'previous-admin',
    updatedAt: new Date('2026-06-01T12:00:00.000Z'),
  };
}

function actor() {
  return {
    id: 'admin-user',
    email: 'admin@example.com',
    name: 'Admin',
    roles: ['ADMIN'],
    permissions: ['settings.update'],
  };
}

interface UpsertArgs {
  where: { key: string };
  update: { value: string; updatedById: string };
  create: { key: string; value: string; updatedById: string };
}

interface SettingRecord {
  key: string;
  value: string;
  updatedById: string | null;
  updatedAt: Date;
}

function asPrismaService(value: unknown): PrismaService {
  return value as PrismaService;
}

function objectContainingRecord<T extends object>(value: T): T {
  return expect.objectContaining(value) as T;
}
