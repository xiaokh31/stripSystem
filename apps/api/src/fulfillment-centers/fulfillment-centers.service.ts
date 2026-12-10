import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AuthenticatedUser } from '../auth/auth-user';
import { canonicalizeUploadFilename } from '../common/upload-filename';
import {
  FulfillmentCenterAuditEventCode,
  FulfillmentCenterImportStatus,
  FulfillmentCenterSource,
} from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import {
  classifyWarehouseListRows,
  type FcImportCounts,
  type FcImportPreviewRow,
  type WarehouseListSourceRow,
} from './fulfillment-center-import-classifier';
import {
  FC_ERROR_CODES,
  normalizeFcAddress,
  normalizeFcCode,
  normalizePostalCode,
  podPrintAddress,
} from './fulfillment-center-rules';
import { FulfillmentCenterWorkerService } from './fulfillment-center-worker.service';
import type {
  CreateFulfillmentCenterDto,
  FcActiveFilter,
  FcImportResultRowDto,
  FulfillmentCenterAuditEventResponseDto,
  FulfillmentCenterDeleteResponseDto,
  FulfillmentCenterImportResponseDto,
  FulfillmentCenterListResponseDto,
  FulfillmentCenterResponseDto,
  ListFulfillmentCentersQueryDto,
  UpdateFulfillmentCenterDto,
} from './dto/fulfillment-center.dto';

const IMPORT_STORAGE_DIR = 'fulfillment-center-imports';
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const MACRO_MARKER = Buffer.from('vbaProject.bin', 'latin1');

interface FulfillmentCenterRecord {
  id: string;
  code: string;
  address: string;
  postalCode: string;
  active: boolean;
  source: string;
  importId: string | null;
  createdById: string | null;
  updatedById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface FulfillmentCenterImportRecord {
  id: string;
  originalFilename: string;
  storedPath: string;
  fileSha256: string;
  fileSizeBytes: bigint | number;
  status: string;
  sourceRows: unknown;
  rowCount: number;
  newCount: number;
  sameCount: number;
  conflictCount: number;
  invalidCount: number;
  createdCount: number;
  uploadedById: string | null;
  confirmedById: string | null;
  confirmedAt: Date | null;
  createdAt: Date;
}

interface FcSnapshot {
  code: string;
  address: string;
  postalCode: string;
  active: boolean;
}

interface ConfirmedImportSnapshot {
  fileSha256: string;
  counts: FcImportCounts;
  createdCount: number;
  createdCodes: string[];
  resultRows: FcImportResultRowDto[];
}

type Tx = Pick<
  PrismaService,
  | 'fulfillmentCenter'
  | 'fulfillmentCenterImport'
  | 'fulfillmentCenterAuditEvent'
  | '$queryRaw'
>;

@Injectable()
export class FulfillmentCentersService {
  private readonly storageRoot: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: FulfillmentCenterWorkerService,
    configService: ConfigService,
  ) {
    this.storageRoot = configService.getOrThrow<string>('app.storageRoot');
  }

  async list(
    query: ListFulfillmentCentersQueryDto,
  ): Promise<FulfillmentCenterListResponseDto> {
    const term = query.q?.trim() ?? '';
    const status: FcActiveFilter = query.status ?? 'all';
    const records = (await this.prisma.fulfillmentCenter.findMany({
      where: {
        ...(status === 'all' ? {} : { active: status === 'active' }),
        ...(term
          ? {
              OR: [
                { code: { contains: term, mode: 'insensitive' } },
                { address: { contains: term, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ code: 'asc' }],
    })) as FulfillmentCenterRecord[];
    return { items: records.map(toResponse), total: records.length };
  }

  async getById(id: string): Promise<FulfillmentCenterResponseDto> {
    return toResponse(await this.findOrThrow(this.prisma, id));
  }

  async create(
    dto: CreateFulfillmentCenterDto,
    actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterResponseDto> {
    const fields = normalizeFields(dto);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = (await tx.fulfillmentCenter.create({
          data: {
            ...fields,
            active: true,
            source: FulfillmentCenterSource.MANUAL,
            createdById: actor.id,
            updatedById: actor.id,
          },
        })) as FulfillmentCenterRecord;
        await this.audit(tx, actor, {
          eventCode: FulfillmentCenterAuditEventCode.CREATED,
          record: created,
          before: null,
          after: snapshot(created),
        });
        return toResponse(created);
      });
    } catch (error) {
      throw mapWriteError(error);
    }
  }

  async update(
    id: string,
    dto: UpdateFulfillmentCenterDto,
    actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterResponseDto> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await this.findOrThrow(tx, id, true);
        const next = normalizeFields({
          code: dto.code ?? current.code,
          address: dto.address ?? current.address,
          postalCode: dto.postalCode ?? current.postalCode,
        });
        if (
          next.code === current.code &&
          next.address === current.address &&
          next.postalCode === current.postalCode
        ) {
          return toResponse(current);
        }
        const updated = (await tx.fulfillmentCenter.update({
          where: { id },
          data: { ...next, updatedById: actor.id },
        })) as FulfillmentCenterRecord;
        await this.audit(tx, actor, {
          eventCode: FulfillmentCenterAuditEventCode.UPDATED,
          record: updated,
          before: snapshot(current),
          after: snapshot(updated),
        });
        return toResponse(updated);
      });
    } catch (error) {
      throw mapWriteError(error);
    }
  }

  async setActive(
    id: string,
    active: boolean,
    actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.findOrThrow(tx, id, true);
      if (current.active === active) {
        return toResponse(current);
      }
      const updated = (await tx.fulfillmentCenter.update({
        where: { id },
        data: { active, updatedById: actor.id },
      })) as FulfillmentCenterRecord;
      await this.audit(tx, actor, {
        eventCode: active
          ? FulfillmentCenterAuditEventCode.ACTIVATED
          : FulfillmentCenterAuditEventCode.DEACTIVATED,
        record: updated,
        before: snapshot(current),
        after: snapshot(updated),
      });
      return toResponse(updated);
    });
  }

  /**
   * Deletes an unreferenced record. A POD that references it (AMZ-POD-05,
   * ON DELETE RESTRICT) makes the database reject the delete, which is
   * returned as FC_IN_USE; such a record can only be deactivated.
   */
  async delete(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterDeleteResponseDto> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await this.findOrThrow(tx, id, true);
        await tx.fulfillmentCenter.delete({ where: { id } });
        await this.audit(tx, actor, {
          eventCode: FulfillmentCenterAuditEventCode.DELETED,
          record: current,
          before: snapshot(current),
          after: null,
        });
        return { id: current.id, code: current.code, deleted: true as const };
      });
    } catch (error) {
      if (prismaErrorCode(error) === 'P2003') {
        throw new ConflictException({
          code: FC_ERROR_CODES.inUse,
          message:
            'The Fulfillment Center is referenced by a POD and can only be deactivated.',
          details: { id },
        });
      }
      throw error;
    }
  }

  async listAuditEvents(
    id: string,
  ): Promise<{ items: FulfillmentCenterAuditEventResponseDto[] }> {
    const events = (await this.prisma.fulfillmentCenterAuditEvent.findMany({
      where: { fulfillmentCenterId: id },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 200,
    })) as Array<{
      id: string;
      eventCode: string;
      fulfillmentCenterId: string | null;
      codeSnapshot: string | null;
      importId: string | null;
      before: unknown;
      after: unknown;
      actorUserId: string | null;
      actorDisplaySnapshot: string;
      occurredAt: Date;
    }>;
    return {
      items: events.map((event) => ({
        ...event,
        occurredAt: event.occurredAt.toISOString(),
      })),
    };
  }

  async previewImport(
    file: Express.Multer.File | undefined,
    actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterImportResponseDto> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw badRequest(
        FC_ERROR_CODES.importFileRequired,
        'An .xlsx Warehouse List workbook must be uploaded in the file field.',
      );
    }
    const lowerName = (file.originalname ?? '').toLowerCase();
    if (lowerName.endsWith('.xlsm') || file.buffer.includes(MACRO_MARKER)) {
      throw badRequest(
        FC_ERROR_CODES.importMacroRejected,
        'Macro-enabled workbooks are rejected.',
      );
    }
    if (
      !lowerName.endsWith('.xlsx') ||
      !file.buffer.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)
    ) {
      throw badRequest(
        FC_ERROR_CODES.importFileInvalid,
        'Only .xlsx workbooks are accepted.',
      );
    }

    const fileSha256 = createHash('sha256').update(file.buffer).digest('hex');
    const storedPath = await this.preserveOriginal(fileSha256, file.buffer);
    const read = await this.worker.readWarehouseList(storedPath);
    if (read.status === 'ERROR') {
      throw badRequest(read.code, 'The Warehouse List workbook was rejected.');
    }

    const existing = await this.prisma.fulfillmentCenter.findMany({
      select: { id: true, code: true, address: true, postalCode: true },
    });
    const classified = classifyWarehouseListRows(read.rows, existing);
    const filename = canonicalizeUploadFilename(
      file.originalname ?? '',
      '.xlsx',
      fileSha256,
    ).originalFilename;

    const pending = (await this.prisma.fulfillmentCenterImport.findFirst({
      where: { fileSha256, status: FulfillmentCenterImportStatus.PREVIEWED },
      orderBy: { createdAt: 'desc' },
    })) as FulfillmentCenterImportRecord | null;
    const data = {
      originalFilename: filename,
      storedPath,
      fileSizeBytes: BigInt(file.buffer.length),
      sourceRows: read.rows as unknown as object,
      ...classified.counts,
    };
    const batch = (
      pending
        ? await this.prisma.fulfillmentCenterImport.update({
            where: { id: pending.id },
            data,
          })
        : await this.prisma.fulfillmentCenterImport.create({
            data: { ...data, fileSha256, uploadedById: actor.id },
          })
    ) as FulfillmentCenterImportRecord;
    return importResponse(batch, classified.rows, null, false);
  }

  async getImport(id: string): Promise<FulfillmentCenterImportResponseDto> {
    const batch = await this.findImportOrThrow(id);
    if (batch.status === FulfillmentCenterImportStatus.CONFIRMED) {
      return importResponse(batch, [], await this.confirmedSnapshot(id), true);
    }
    const existing = await this.prisma.fulfillmentCenter.findMany({
      select: { id: true, code: true, address: true, postalCode: true },
    });
    const classified = classifyWarehouseListRows(sourceRows(batch), existing);
    return importResponse(
      { ...batch, ...classified.counts },
      classified.rows,
      null,
      false,
    );
  }

  /**
   * Inserts every row that is NEW at confirmation time, in one transaction.
   * The batch row is locked; a second confirmation of the same batch returns
   * the stored result, and a new batch of the same file classifies its rows
   * as SAME, so the same SHA-256 never creates duplicates.
   */
  async confirmImport(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterImportResponseDto> {
    let outcome: { batch: FulfillmentCenterImportRecord; replay: boolean };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM fulfillment_center_imports WHERE id = ${id} FOR UPDATE
        `;
        if (locked.length === 0) {
          throw importNotFound(id);
        }
        const batch = (await tx.fulfillmentCenterImport.findUnique({
          where: { id },
        })) as FulfillmentCenterImportRecord;
        if (batch.status === FulfillmentCenterImportStatus.CONFIRMED) {
          return { batch, replay: true };
        }

        const existing = await tx.fulfillmentCenter.findMany({
          select: { id: true, code: true, address: true, postalCode: true },
        });
        const classified = classifyWarehouseListRows(
          sourceRows(batch),
          existing,
        );
        const createdCodes: string[] = [];
        for (const row of classified.rows) {
          if (row.status !== 'NEW' || !row.postalCode) {
            continue;
          }
          const created = (await tx.fulfillmentCenter.create({
            data: {
              code: row.code,
              address: row.address,
              postalCode: row.postalCode,
              active: true,
              source: FulfillmentCenterSource.IMPORT,
              importId: batch.id,
              createdById: actor.id,
              updatedById: actor.id,
            },
          })) as FulfillmentCenterRecord;
          createdCodes.push(created.code);
          await this.audit(tx, actor, {
            eventCode: FulfillmentCenterAuditEventCode.CREATED,
            record: created,
            importId: batch.id,
            before: null,
            after: snapshot(created),
          });
        }

        const confirmed: ConfirmedImportSnapshot = {
          fileSha256: batch.fileSha256,
          counts: classified.counts,
          createdCount: createdCodes.length,
          createdCodes,
          resultRows: classified.rows.map(resultRow),
        };
        await this.audit(tx, actor, {
          eventCode: FulfillmentCenterAuditEventCode.IMPORT_CONFIRMED,
          record: null,
          importId: batch.id,
          before: null,
          after: confirmed,
        });
        const updated = (await tx.fulfillmentCenterImport.update({
          where: { id },
          data: {
            ...classified.counts,
            status: FulfillmentCenterImportStatus.CONFIRMED,
            createdCount: createdCodes.length,
            confirmedById: actor.id,
            confirmedAt: new Date(),
          },
        })) as FulfillmentCenterImportRecord;
        return { batch: updated, replay: false };
      });
    } catch (error) {
      if (prismaErrorCode(error) === 'P2002') {
        throw new ConflictException({
          code: FC_ERROR_CODES.importStalePreview,
          message:
            'The Warehouse List changed during confirmation; preview the file again.',
          details: { id },
        });
      }
      throw error;
    }
    return importResponse(
      outcome.batch,
      [],
      await this.confirmedSnapshot(id),
      outcome.replay,
    );
  }

  private async confirmedSnapshot(
    importId: string,
  ): Promise<ConfirmedImportSnapshot | null> {
    const event = (await this.prisma.fulfillmentCenterAuditEvent.findFirst({
      where: {
        importId,
        eventCode: FulfillmentCenterAuditEventCode.IMPORT_CONFIRMED,
      },
      orderBy: { occurredAt: 'desc' },
    })) as { after: unknown } | null;
    return (event?.after as ConfirmedImportSnapshot | undefined) ?? null;
  }

  private async findImportOrThrow(
    id: string,
  ): Promise<FulfillmentCenterImportRecord> {
    const batch = (await this.prisma.fulfillmentCenterImport.findUnique({
      where: { id },
    })) as FulfillmentCenterImportRecord | null;
    if (!batch) {
      throw importNotFound(id);
    }
    return batch;
  }

  private async findOrThrow(
    client: Pick<Tx, 'fulfillmentCenter' | '$queryRaw'>,
    id: string,
    lock = false,
  ): Promise<FulfillmentCenterRecord> {
    if (lock) {
      await client.$queryRaw`
        SELECT id FROM fulfillment_centers WHERE id = ${id} FOR UPDATE
      `;
    }
    const record = (await client.fulfillmentCenter.findUnique({
      where: { id },
    })) as FulfillmentCenterRecord | null;
    if (!record) {
      throw new NotFoundException({
        code: FC_ERROR_CODES.notFound,
        message: 'Fulfillment Center not found.',
        details: { id },
      });
    }
    return record;
  }

  private async audit(
    tx: Pick<Tx, 'fulfillmentCenterAuditEvent'>,
    actor: AuthenticatedUser,
    event: {
      eventCode: FulfillmentCenterAuditEventCode;
      record: FulfillmentCenterRecord | null;
      importId?: string;
      before: unknown;
      after: unknown;
    },
  ): Promise<void> {
    await tx.fulfillmentCenterAuditEvent.create({
      data: {
        eventCode: event.eventCode,
        fulfillmentCenterId: event.record?.id ?? null,
        codeSnapshot: event.record?.code ?? null,
        importId: event.importId ?? null,
        before: event.before ?? undefined,
        after: event.after ?? undefined,
        actorUserId: actor.id,
        actorDisplaySnapshot: actor.name ?? actor.email ?? actor.id,
      },
    });
  }

  private async preserveOriginal(
    fileSha256: string,
    bytes: Buffer,
  ): Promise<string> {
    const directory = resolve(this.storageRoot, IMPORT_STORAGE_DIR);
    await mkdir(directory, { recursive: true });
    const storedPath = join(directory, `${fileSha256}.xlsx`);
    try {
      await writeFile(storedPath, bytes, { flag: 'wx' });
    } catch (error) {
      // Same SHA-256 means the same bytes are already preserved.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
    return storedPath;
  }
}

function normalizeFields(input: {
  code: string;
  address: string;
  postalCode: string;
}): { code: string; address: string; postalCode: string } {
  const code = normalizeFcCode(input.code);
  if (!code) {
    throw badRequest(
      FC_ERROR_CODES.codeInvalid,
      'Code must be 2-10 letters or digits.',
    );
  }
  const address = normalizeFcAddress(input.address);
  if (!address) {
    throw badRequest(
      FC_ERROR_CODES.addressInvalid,
      'Address must be 1-200 characters.',
    );
  }
  const postalCode = normalizePostalCode(input.postalCode);
  if (!postalCode) {
    throw badRequest(
      FC_ERROR_CODES.postalCodeInvalid,
      'Postal code must be a Canadian postal code (A1A 1A1).',
    );
  }
  return { code, address, postalCode };
}

function snapshot(record: FulfillmentCenterRecord): FcSnapshot {
  return {
    code: record.code,
    address: record.address,
    postalCode: record.postalCode,
    active: record.active,
  };
}

function toResponse(
  record: FulfillmentCenterRecord,
): FulfillmentCenterResponseDto {
  return {
    id: record.id,
    code: record.code,
    address: record.address,
    postalCode: record.postalCode,
    printAddress: podPrintAddress(record),
    active: record.active,
    source: record.source,
    importId: record.importId,
    createdById: record.createdById,
    updatedById: record.updatedById,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function sourceRows(
  batch: FulfillmentCenterImportRecord,
): WarehouseListSourceRow[] {
  return Array.isArray(batch.sourceRows)
    ? (batch.sourceRows as WarehouseListSourceRow[])
    : [];
}

function resultRow(row: FcImportPreviewRow): FcImportResultRowDto {
  return {
    rowNo: row.rowNo,
    code: row.code,
    status: row.status,
    resultCode: row.resultCode,
  };
}

function importResponse(
  batch: FulfillmentCenterImportRecord,
  previewRows: FcImportPreviewRow[],
  confirmed: ConfirmedImportSnapshot | null,
  alreadyConfirmed: boolean,
): FulfillmentCenterImportResponseDto {
  return {
    id: batch.id,
    status:
      batch.status === FulfillmentCenterImportStatus.CONFIRMED
        ? 'CONFIRMED'
        : 'PREVIEWED',
    originalFilename: batch.originalFilename,
    fileSha256: batch.fileSha256,
    fileSizeBytes: Number(batch.fileSizeBytes),
    counts: {
      rowCount: batch.rowCount,
      newCount: batch.newCount,
      sameCount: batch.sameCount,
      conflictCount: batch.conflictCount,
      invalidCount: batch.invalidCount,
    },
    createdCount: batch.createdCount,
    createdCodes: confirmed?.createdCodes ?? [],
    previewRows,
    resultRows: confirmed?.resultRows ?? [],
    alreadyConfirmed,
    uploadedById: batch.uploadedById,
    confirmedById: batch.confirmedById,
    confirmedAt: batch.confirmedAt ? batch.confirmedAt.toISOString() : null,
    createdAt: batch.createdAt.toISOString(),
  };
}

function badRequest(code: string, message: string): BadRequestException {
  return new BadRequestException({ code, message, details: {} });
}

function importNotFound(id: string): NotFoundException {
  return new NotFoundException({
    code: FC_ERROR_CODES.importNotFound,
    message: 'Warehouse List import not found.',
    details: { id },
  });
}

function prismaErrorCode(error: unknown): string | null {
  return error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
    ? (error as { code: string }).code
    : null;
}

function mapWriteError(error: unknown): unknown {
  if (error instanceof HttpException) {
    return error;
  }
  if (prismaErrorCode(error) === 'P2002') {
    return new ConflictException({
      code: FC_ERROR_CODES.codeDuplicate,
      message: 'A Fulfillment Center with this code already exists.',
      details: {},
    });
  }
  return error;
}
