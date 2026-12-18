import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import { operationalTimeZone } from './../src/common/operational-time';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  adminAuthHeader,
  configureAuthTestEnv,
  installAuthMock,
  officeAuthHeader,
} from './auth-test-helpers';

interface ErrorBody {
  code: string;
}

interface OperationalSettingField {
  key: string;
  value: string;
  editable: boolean;
  inputType: string;
  readOnlyReason: string | null;
  options?: Array<{ label: string; value: string }>;
  updatedAt: string | null;
}

interface OperationalSettingsBody {
  fields: OperationalSettingField[];
}

const EDITABLE_KEYS = [
  'palletLengthM',
  'palletWidthM',
  'unloadingWageOceanContainerRateCad',
  'unloadingWageUsToCanadaTransferRateCad',
];

// WEB-OPS-13 business rule 3: read-only values are what the system uses.
const READ_ONLY_VALUES: Record<string, [string, string]> = {
  operationalTimeZone: [operationalTimeZone(), 'DEPLOYMENT_CONFIG'],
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

interface PalletPolicyBody {
  palletLengthM: string;
  palletWidthM: string;
  lowHeightCapacityCbm: string;
  otherDestinationCapacityCbm: string;
  settingsRevision: string;
}

interface OperationalSettingsMutationBody {
  audit: {
    actorUserId: string;
    action: string;
    changedKeys: string[];
  };
  palletPolicy: PalletPolicyBody;
  settings: OperationalSettingsBody;
}

describe('Settings API (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: ReturnType<typeof createSettingsPrismaMock>;

  beforeEach(async () => {
    configureAuthTestEnv();
    // Old rows for keys that are read-only now stay in the database and must
    // not change what the API returns.
    prisma = createSettingsPrismaMock([
      storedSetting('deliveryPhase', 'P2 Office'),
      storedSetting('siteName', 'Old site name'),
      storedSetting('operationalTimeZone', 'America/Toronto'),
      storedSetting('qrTargetSizeMm', '30'),
    ]);
    installAuthMock(prisma);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('allows signed-in users to read operational settings', async () => {
    await request(app.getHttpServer())
      .get('/api/settings/operational')
      .set('Authorization', officeAuthHeader())
      .expect(200)
      .expect((response) => {
        const body = response.body as OperationalSettingsBody;
        expect(body.fields).toHaveLength(17);
        expect(
          body.fields
            .filter((field) => field.editable)
            .map((field) => field.key)
            .sort(),
        ).toEqual(EDITABLE_KEYS);
        for (const field of body.fields.filter((item) => item.editable)) {
          expect(field.readOnlyReason).toBeNull();
        }
        for (const [key, [value, reason]] of Object.entries(READ_ONLY_VALUES)) {
          const field = body.fields.find((item) => item.key === key);
          expect({ key, ...field }).toMatchObject({
            key,
            editable: false,
            readOnlyReason: reason,
            updatedAt: null,
            value,
          });
          if (field?.inputType === 'select') {
            expect(field.options?.map((option) => option.value)).toEqual([
              value,
            ]);
          }
        }
      });

    await request(app.getHttpServer())
      .get('/api/settings/pallet-policy')
      .set('Authorization', officeAuthHeader())
      .expect(200)
      .expect((response) => {
        expect(response.body as PalletPolicyBody).toMatchObject({
          palletLengthM: '1.0',
          palletWidthM: '1.2',
          lowHeightCapacityCbm: '2.04',
          otherDestinationCapacityCbm: '2.64',
        });
      });
  });

  it('allows ADMIN to update operational settings', async () => {
    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      // WEB-OPS-13: only settings the backend reads are sent; deliveryPhase
      // and siteName are read-only now.
      .send({
        values: {
          palletLengthM: '1.1',
          palletWidthM: '1.2',
          unloadingWageOceanContainerRateCad: '320',
        },
      })
      .expect(200)
      .expect((response) => {
        const body = response.body as OperationalSettingsMutationBody;
        expect(body.audit).toEqual({
          actorUserId: 'auth-admin',
          action: 'settings.update',
          changedKeys: [
            'palletLengthM',
            'palletWidthM',
            'unloadingWageOceanContainerRateCad',
          ],
        });
        expect(body.palletPolicy).toMatchObject({
          palletLengthM: '1.1',
          palletWidthM: '1.2',
          lowHeightCapacityCbm: '2.244',
          otherDestinationCapacityCbm: '2.904',
        });
        expect(
          body.settings.fields.find(
            (field) => field.key === 'unloadingWageOceanContainerRateCad',
          ),
        ).toEqual(expect.objectContaining({ value: '320' }));
        expect(
          body.settings.fields.find((field) => field.key === 'deliveryPhase'),
        ).toEqual(
          expect.objectContaining({ value: 'Production', updatedAt: null }),
        );
      });
  });

  it('rejects every read-only key and mixed requests without writing', async () => {
    for (const key of Object.keys(READ_ONLY_VALUES)) {
      await request(app.getHttpServer())
        .patch('/api/settings/operational')
        .set('Authorization', adminAuthHeader())
        .send({ values: { [key]: READ_ONLY_VALUES[key][0] } })
        .expect(400)
        .expect((response) => {
          expect(response.body as ErrorBody).toMatchObject({
            code: 'SETTING_NOT_EDITABLE',
          });
        });
    }

    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      .send({
        values: {
          unloadingWageOceanContainerRateCad: '320',
          operationalTimeZone: 'America/Vancouver',
        },
      })
      .expect(400)
      .expect((response) => {
        expect((response.body as ErrorBody).code).toBe('SETTING_NOT_EDITABLE');
      });
    expect(prisma.operationalSetting.upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();

    await request(app.getHttpServer())
      .get('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      .expect(200)
      .expect((response) => {
        const body = response.body as OperationalSettingsBody;
        expect(
          body.fields.find(
            (field) => field.key === 'unloadingWageOceanContainerRateCad',
          ),
        ).toMatchObject({ value: '300', updatedAt: null });
      });

    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      .send({ values: { unloadingWageUsToCanadaTransferRateCad: '380' } })
      .expect(200)
      .expect((response) => {
        const body = response.body as OperationalSettingsMutationBody;
        expect(body.audit.changedKeys).toEqual([
          'unloadingWageUsToCanadaTransferRateCad',
        ]);
      });
    expect(prisma.operationalSetting.upsert).toHaveBeenCalledTimes(1);
  });

  it('rejects OFFICE updates and invalid ADMIN payloads', async () => {
    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', officeAuthHeader())
      .send({ values: { unloadingWageOceanContainerRateCad: '320' } })
      .expect(403)
      .expect((response) => {
        expect((response.body as ErrorBody).code).toBe('FORBIDDEN');
      });

    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      .send({ values: { palletWidthM: '1.1', palletLengthM: '0' } })
      .expect(400)
      .expect((response) => {
        expect((response.body as ErrorBody).code).toBe(
          'PALLET_DIMENSION_INVALID',
        );
      });

    await request(app.getHttpServer())
      .get('/api/settings/pallet-policy')
      .set('Authorization', adminAuthHeader())
      .expect(200)
      .expect((response) => {
        expect(response.body as PalletPolicyBody).toMatchObject({
          palletLengthM: '1.0',
          palletWidthM: '1.2',
        });
      });

    for (const invalidValue of [
      '',
      'not-a-number',
      '-1',
      'NaN',
      'Infinity',
      '0.099',
      '3.001',
      '1.0000',
      1.2,
    ]) {
      await request(app.getHttpServer())
        .patch('/api/settings/operational')
        .set('Authorization', adminAuthHeader())
        .send({ values: { palletLengthM: invalidValue } })
        .expect(400)
        .expect((response) => {
          expect((response.body as ErrorBody).code).toBe(
            'PALLET_DIMENSION_INVALID',
          );
        });
    }

    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      .send({ values: { lowHeightM: '9.9' } })
      .expect(400)
      .expect((response) => {
        expect((response.body as ErrorBody).code).toBe('UNKNOWN_SETTING_KEY');
      });

    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      // WEB-OPS-13: no editable select setting is left (deliveryPhase is
      // read-only), so the range check of an editable rate is covered instead.
      .send({ values: { unloadingWageOceanContainerRateCad: '-1' } })
      .expect(400)
      .expect((response) => {
        expect((response.body as ErrorBody).code).toBe(
          'SETTING_VALUE_TOO_SMALL',
        );
      });

    await request(app.getHttpServer())
      .patch('/api/settings/operational')
      .set('Authorization', adminAuthHeader())
      .send({ values: { labelWidthMm: '160' } })
      .expect(400)
      .expect((response) => {
        expect((response.body as ErrorBody).code).toBe('SETTING_NOT_EDITABLE');
      });
  });
});

function createSettingsPrismaMock(initialRecords: SettingRecord[] = []) {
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

interface SettingRecord {
  key: string;
  value: string;
  updatedById: string | null;
  updatedAt: Date;
}

interface UpsertArgs {
  where: { key: string };
  update: { value: string; updatedById: string };
  create: { key: string; value: string; updatedById: string };
}
