import { ConfigService } from '@nestjs/config';
import type { AuthenticatedUser } from '../auth/auth-user';
import type { PrismaService } from '../prisma/prisma.service';
import type { FulfillmentCenterWorkerService } from './fulfillment-center-worker.service';
import { FulfillmentCentersService } from './fulfillment-centers.service';

const actor: AuthenticatedUser = {
  id: 'user-office',
  email: 'office@example.invalid',
  name: 'Office Tester',
  roles: ['OFFICE'],
  permissions: ['pod.warehouse.manage'],
};

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fc-1',
    code: 'TST1',
    address: '1 Test Way, Testville, AB T0T 0T0',
    postalCode: 'T0T 0T0',
    active: true,
    source: 'MANUAL',
    importId: null,
    createdById: actor.id,
    updatedById: actor.id,
    createdAt: new Date('2026-12-10T12:00:00Z'),
    updatedAt: new Date('2026-12-10T12:00:00Z'),
    ...overrides,
  };
}

function createService() {
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'fc-1' }]),
    fulfillmentCenter: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        record(data),
      ),
      findUnique: jest.fn().mockResolvedValue(record()),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        record(data),
      ),
      delete: jest.fn().mockResolvedValue(record()),
      findMany: jest.fn().mockResolvedValue([]),
    },
    fulfillmentCenterAuditEvent: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        audits.push(data);
        return data;
      }),
    },
    fulfillmentCenterImport: {},
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => {
      const before = audits.length;
      try {
        return await fn(tx);
      } catch (error) {
        audits.splice(before);
        throw error;
      }
    }),
  };
  const config = {
    getOrThrow: () => '/tmp/fc-spec-storage',
  } as unknown as ConfigService;
  const service = new FulfillmentCentersService(
    prisma as unknown as PrismaService,
    {} as FulfillmentCenterWorkerService,
    config,
  );
  return { service, tx, audits };
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as { getResponse(): { code: string } }).getResponse().code;
  }
  throw new Error('expected rejection');
}

describe('FulfillmentCentersService', () => {
  it('creates a normalized record and audits actor, time and after value', async () => {
    const { service, tx, audits } = createService();
    const created = await service.create(
      {
        code: ' tst1 ',
        address: ' 1 Test Way,  Testville ',
        postalCode: 't0t0t0',
      },
      actor,
    );
    expect(tx.fulfillmentCenter.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        code: 'TST1',
        address: '1 Test Way, Testville',
        postalCode: 'T0T 0T0',
        source: 'MANUAL',
        createdById: actor.id,
      }),
    });
    expect(created.printAddress).toBe('TST1, 1 Test Way, Testville T0T 0T0');
    expect(audits).toEqual([
      expect.objectContaining({
        eventCode: 'CREATED',
        actorUserId: actor.id,
        actorDisplaySnapshot: 'Office Tester',
        after: {
          code: 'TST1',
          address: '1 Test Way, Testville',
          postalCode: 'T0T 0T0',
          active: true,
        },
      }),
    ]);
  });

  it('returns stable validation codes before touching the database', async () => {
    const { service, tx } = createService();
    await expect(
      errorCode(
        service.create(
          { code: 'X', address: 'A', postalCode: 'T0T 0T0' },
          actor,
        ),
      ),
    ).resolves.toBe('FC_CODE_INVALID');
    await expect(
      errorCode(
        service.create(
          { code: 'TST1', address: ' ', postalCode: 'T0T 0T0' },
          actor,
        ),
      ),
    ).resolves.toBe('FC_ADDRESS_INVALID');
    await expect(
      errorCode(
        service.create(
          { code: 'TST1', address: 'A', postalCode: '12345' },
          actor,
        ),
      ),
    ).resolves.toBe('FC_POSTAL_CODE_INVALID');
    expect(tx.fulfillmentCenter.create).not.toHaveBeenCalled();
  });

  it('maps a unique violation (including inactive rows) to FC_CODE_DUPLICATE', async () => {
    const { service, tx, audits } = createService();
    tx.fulfillmentCenter.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(
      errorCode(
        service.create(
          { code: 'TST1', address: 'A', postalCode: 'T0T 0T0' },
          actor,
        ),
      ),
    ).resolves.toBe('FC_CODE_DUPLICATE');
    expect(audits).toHaveLength(0);
  });

  it('audits updates with before and after values and skips no-op edits', async () => {
    const { service, tx, audits } = createService();
    await service.update(
      'fc-1',
      { address: '1 Test Way, Testville, AB T0T 0T0' },
      actor,
    );
    expect(tx.fulfillmentCenter.update).not.toHaveBeenCalled();
    expect(audits).toHaveLength(0);

    await service.update('fc-1', { postalCode: 't1t 1t1' }, actor);
    expect(audits).toEqual([
      expect.objectContaining({
        eventCode: 'UPDATED',
        before: expect.objectContaining({ postalCode: 'T0T 0T0' }),
        after: expect.objectContaining({ postalCode: 'T1T 1T1' }),
      }),
    ]);
  });

  it('deactivates and activates with audit and is idempotent', async () => {
    const { service, tx, audits } = createService();
    await service.setActive('fc-1', true, actor);
    expect(audits).toHaveLength(0);
    await service.setActive('fc-1', false, actor);
    tx.fulfillmentCenter.findUnique.mockResolvedValueOnce(
      record({ active: false }),
    );
    await service.setActive('fc-1', true, actor);
    expect(audits.map((audit) => audit.eventCode)).toEqual([
      'DEACTIVATED',
      'ACTIVATED',
    ]);
  });

  it('deletes an unreferenced record with a DELETED audit', async () => {
    const { service, audits } = createService();
    await expect(service.delete('fc-1', actor)).resolves.toEqual({
      id: 'fc-1',
      code: 'TST1',
      deleted: true,
    });
    expect(audits).toEqual([
      expect.objectContaining({
        eventCode: 'DELETED',
        fulfillmentCenterId: 'fc-1',
        codeSnapshot: 'TST1',
        before: expect.objectContaining({ code: 'TST1' }),
      }),
    ]);
  });

  it('refuses to delete a record referenced by a POD (FC_IN_USE) and keeps no audit', async () => {
    const { service, tx, audits } = createService();
    tx.fulfillmentCenter.delete.mockRejectedValueOnce({ code: 'P2003' });
    await expect(errorCode(service.delete('fc-1', actor))).resolves.toBe(
      'FC_IN_USE',
    );
    expect(audits).toHaveLength(0);
  });

  it('returns FC_NOT_FOUND for unknown ids', async () => {
    const { service, tx } = createService();
    tx.fulfillmentCenter.findUnique.mockResolvedValueOnce(null);
    await expect(
      errorCode(service.setActive('missing', false, actor)),
    ).resolves.toBe('FC_NOT_FOUND');
  });

  it('rejects missing, non-xlsx, non-zip and macro uploads before storing them', async () => {
    const { service } = createService();
    const upload = (originalname: string, buffer: Buffer) =>
      ({ originalname, buffer }) as Express.Multer.File;
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]);
    await expect(
      errorCode(service.previewImport(undefined, actor)),
    ).resolves.toBe('FC_IMPORT_FILE_REQUIRED');
    await expect(
      errorCode(service.previewImport(upload('list.xls', zip), actor)),
    ).resolves.toBe('FC_IMPORT_FILE_INVALID');
    await expect(
      errorCode(
        service.previewImport(
          upload('list.xlsx', Buffer.from('plain text')),
          actor,
        ),
      ),
    ).resolves.toBe('FC_IMPORT_FILE_INVALID');
    await expect(
      errorCode(service.previewImport(upload('list.xlsm', zip), actor)),
    ).resolves.toBe('FC_IMPORT_MACRO_REJECTED');
    await expect(
      errorCode(
        service.previewImport(
          upload(
            'list.xlsx',
            Buffer.concat([zip, Buffer.from('xl/vbaProject.bin')]),
          ),
          actor,
        ),
      ),
    ).resolves.toBe('FC_IMPORT_MACRO_REJECTED');
  });
});
