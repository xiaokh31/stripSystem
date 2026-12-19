import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { AsyncJobsService } from '../async-jobs/async-jobs.service';
import { ASYNC_JOB_TARGET_TYPES } from '../async-jobs/async-jobs.types';
import type { AuthenticatedUser } from '../auth/auth-user';
import {
  operationalTimeZone,
  operationalUsDateTimeText,
  zonedMidnightUtc,
} from '../common/operational-time';
import { podPrintAddress } from '../fulfillment-centers/fulfillment-center-rules';
import {
  AsyncJobStatus,
  AsyncJobType,
  GeneratedFileStatus,
  GeneratedFileType,
  PodAuditEventCode,
  PodDocumentStatus,
  PodGenerationStatus,
} from '../generated/prisma/enums';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type {
  ListPodDocumentsQueryDto,
  PodAuditEventDto,
  PodCandidatesQueryDto,
  PodCandidatesResponseDto,
  PodDocumentDetailResponseDto,
  PodDocumentListResponseDto,
  PodDocumentResponseDto,
  PodFileDownload,
  PodLineWarningDto,
  PodPrintEventDto,
  PodRevisionFileDto,
  PodRevisionResponseDto,
  PodRevisionSummaryDto,
  SavePodDocumentDto,
  SavePodRevisionDto,
} from './dto/pod-document.dto';
import {
  PodRendererService,
  type PodRenderResult,
} from './pod-renderer.service';
import {
  POD_ERROR_CODES,
  POD_WARNING_CODES,
  defaultPallets,
  formatPodNumber,
  fulfillmentCenterAddressSnapshot,
  matchesFulfillmentCenter,
  normalizeSaveInput,
  normalizeVoidReason,
  palletCount,
  parseDateFilter,
  renderPayload,
  resolveLine,
  revisionTotals,
  revisionWarnings,
  type NormalizedSaveInput,
  type PodValidationError,
  type ResolvedLine,
  type RevisionContainerDraft,
  type SourceLine,
} from './pod-rules';

const POD_ASYNC_TARGET_TYPE = ASYNC_JOB_TARGET_TYPES.podRevision;
const POD_STORAGE_DIR = 'pod-documents';
const POD_NUMBER_LOCK_KEY = 'pod_document_number';
const PDF_MIME = 'application/pdf';
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

type Db = PrismaService | Prisma.TransactionClient;

interface FcRecord {
  id: string;
  code: string;
  address: string;
  postalCode: string;
  active: boolean;
}

const revisionInclude = {
  containers: {
    orderBy: { position: 'asc' },
    include: { lines: { orderBy: { position: 'asc' } } },
  },
  pdfFile: true,
  xlsxFile: true,
} as const satisfies Prisma.PodRevisionInclude;

const documentInclude = {
  fulfillmentCenter: true,
  currentRevision: { include: revisionInclude },
} as const satisfies Prisma.PodDocumentInclude;

type RevisionRecord = Prisma.PodRevisionGetPayload<{
  include: typeof revisionInclude;
}>;
type RevisionWithFiles = Prisma.PodRevisionGetPayload<{
  include: { pdfFile: true; xlsxFile: true };
}>;
type PodDocumentRecord = Prisma.PodDocumentGetPayload<object>;

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

@Injectable()
export class PodDocumentsService {
  private readonly logger = new Logger(PodDocumentsService.name);
  private readonly storageRoot: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly renderer: PodRendererService,
    private readonly asyncJobs: AsyncJobsService,
    configService: ConfigService,
  ) {
    this.storageRoot = resolve(
      configService.getOrThrow<string>('app.storageRoot'),
    );
  }

  // ---------------------------------------------------------------- candidates

  async candidates(
    query: PodCandidatesQueryDto,
  ): Promise<PodCandidatesResponseDto> {
    const db = this.db();
    const fc = await this.findFcOrThrow(db, query.fulfillmentCenterId);
    const containerNo = query.containerNo.trim().toUpperCase();
    const container = containerNo
      ? await db.container.findUnique({
          where: { containerNo },
          select: { id: true, containerNo: true },
        })
      : null;
    if (!container) {
      throw new NotFoundException(
        this.error(POD_ERROR_CODES.containerNotFound, {}),
      );
    }
    const eligibility = await this.loadEligibleContainer(
      db,
      container.id,
      fc,
      query.excludePodDocumentId ?? null,
    );
    const otherPods = await this.fbaOnOtherPods(
      db,
      eligibility.lines
        .map((line) => line.fbaShipmentId)
        .filter((value): value is string => Boolean(value)),
      query.excludePodDocumentId ?? null,
    );
    return {
      container: { id: container.id, containerNo: container.containerNo },
      fulfillmentCenter: { id: fc.id, code: fc.code },
      systemPallets: eligibility.systemPallets,
      usedPallets: eligibility.usedPallets,
      defaultPallets: defaultPallets(
        eligibility.systemPallets,
        eligibility.usedPallets,
      ),
      lines: eligibility.lines.map((line) => {
        const warnings: PodLineWarningDto[] = line.shipmentWarnings.map(
          (warning) => ({ ...warning }),
        );
        const podNumbers = line.fbaShipmentId
          ? otherPods.get(line.fbaShipmentId)
          : undefined;
        if (podNumbers?.length) {
          warnings.push({ code: POD_WARNING_CODES.fbaOnOtherPod, podNumbers });
        }
        return {
          containerLineId: line.id,
          lineNo: line.lineNo,
          fbaShipmentId: line.fbaShipmentId,
          referenceNo: line.referenceNo,
          cartons: line.cartons,
          weightKg: line.weightKg,
          warnings,
        };
      }),
    };
  }

  // ---------------------------------------------------------------- save

  async create(
    dto: SavePodDocumentDto,
    actor: AuthenticatedUser,
  ): Promise<PodDocumentResponseDto> {
    const input = this.normalizeOrThrow(dto);
    const existing = await this.findByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      return this.replayCreate(existing);
    }

    let created: { podId: string; revisionId: string; jobId: string | null };
    try {
      created = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(
            'SELECT pg_advisory_xact_lock(hashtext($1))',
            POD_NUMBER_LOCK_KEY,
          );
          const raced = await tx.podRevision.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
            select: { id: true },
          });
          if (raced) {
            return { podId: '', revisionId: raced.id, jobId: null };
          }
          const fc = await this.findFcOrThrow(tx, input.fulfillmentCenterId);
          if (!fc.active) {
            throw new UnprocessableEntityException(
              this.error(POD_ERROR_CODES.fcInactive, {
                fulfillmentCenterId: fc.id,
              }),
            );
          }
          const draft = await this.buildDraft(tx, input, fc, null);
          const last = await tx.podDocument.findFirst({
            orderBy: { podSequence: 'desc' },
            select: { podSequence: true },
          });
          const podSequence = (last?.podSequence ?? 0) + 1;
          const pod = await tx.podDocument.create({
            data: {
              podSequence,
              podNumber: formatPodNumber(podSequence),
              fulfillmentCenterId: fc.id,
              status: PodDocumentStatus.ACTIVE,
              createdById: actor.id,
            },
          });
          const revisionId = await this.insertRevision(
            tx,
            pod.id,
            1,
            input,
            fc,
            draft,
            actor,
          );
          await tx.podDocument.update({
            where: { id: pod.id },
            data: { currentRevisionId: revisionId, currentRevisionNo: 1 },
          });
          await this.audit(tx, pod.id, PodAuditEventCode.CREATED, actor, 1, {
            revisionId,
            containerCount: draft.length,
            lineCount: draft.reduce((n, c) => n + c.lines.length, 0),
          });
          const jobId = await this.recordGenerationJob(tx, revisionId, actor);
          return { podId: pod.id, revisionId, jobId };
        },
        { timeout: 60_000 },
      );
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        const raced = await this.findByIdempotencyKey(input.idempotencyKey);
        if (raced) {
          return this.replayCreate(raced);
        }
      }
      throw error;
    }
    if (!created.podId) {
      const raced = await this.findByIdempotencyKey(input.idempotencyKey);
      return this.replayCreate(raced!);
    }
    await this.dispatchGeneration(created.jobId, created.revisionId, actor);
    return {
      ...(await this.documentResponse(created.podId)),
      generationJobId: created.jobId,
    };
  }

  async revise(
    podId: string,
    dto: SavePodRevisionDto,
    actor: AuthenticatedUser,
  ): Promise<PodDocumentResponseDto> {
    const input = this.normalizeOrThrow(dto);
    const expectedRevision =
      typeof dto.expectedRevision === 'number' &&
      Number.isInteger(dto.expectedRevision) &&
      dto.expectedRevision >= 1
        ? dto.expectedRevision
        : null;
    if (expectedRevision === null) {
      throw new BadRequestException(
        this.error(POD_ERROR_CODES.expectedRevisionInvalid, {
          errors: [
            {
              code: POD_ERROR_CODES.expectedRevisionInvalid,
              path: 'expectedRevision',
            },
          ],
        }),
      );
    }

    const result = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(
          'SELECT id FROM pod_documents WHERE id = $1 FOR UPDATE',
          podId,
        );
        const pod = await tx.podDocument.findUnique({
          where: { id: podId },
          include: { fulfillmentCenter: true },
        });
        if (!pod) {
          throw new NotFoundException(this.error(POD_ERROR_CODES.notFound, {}));
        }
        const replay = await tx.podRevision.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
          select: { id: true, podDocumentId: true },
        });
        if (replay) {
          if (replay.podDocumentId !== pod.id) {
            throw new ConflictException(
              this.error(POD_ERROR_CODES.idempotencyKeyReused, {}),
            );
          }
          return { revisionId: replay.id, jobId: null, replayed: true };
        }
        if (pod.status === PodDocumentStatus.VOIDED) {
          throw new ConflictException(
            this.error(POD_ERROR_CODES.voided, { podDocumentId: pod.id }),
          );
        }
        if (pod.currentRevisionNo !== expectedRevision) {
          throw new ConflictException(
            this.error(POD_ERROR_CODES.revisionConflict, {
              podDocumentId: pod.id,
              expectedRevision,
              currentRevision: pod.currentRevisionNo,
            }),
          );
        }
        if (input.fulfillmentCenterId !== pod.fulfillmentCenterId) {
          throw new UnprocessableEntityException(
            this.error(POD_ERROR_CODES.fcLocked, { podDocumentId: pod.id }),
          );
        }
        const fc = pod.fulfillmentCenter as FcRecord;
        const draft = await this.buildDraft(tx, input, fc, pod.id);
        const revisionNo = pod.currentRevisionNo + 1;
        const revisionId = await this.insertRevision(
          tx,
          pod.id,
          revisionNo,
          input,
          fc,
          draft,
          actor,
        );
        await tx.podDocument.update({
          where: { id: pod.id },
          data: {
            currentRevisionId: revisionId,
            currentRevisionNo: revisionNo,
          },
        });
        await this.audit(
          tx,
          pod.id,
          PodAuditEventCode.REVISED,
          actor,
          revisionNo,
          {
            revisionId,
            containerCount: draft.length,
            lineCount: draft.reduce((n, c) => n + c.lines.length, 0),
          },
        );
        const jobId = await this.recordGenerationJob(tx, revisionId, actor);
        return { revisionId, jobId, replayed: false };
      },
      { timeout: 60_000 },
    );
    if (!result.replayed) {
      await this.dispatchGeneration(result.jobId, result.revisionId, actor);
    }
    return {
      ...(await this.documentResponse(podId)),
      generationJobId: result.jobId,
    };
  }

  // ---------------------------------------------------------------- generation

  async generate(
    podId: string,
    revisionNo: number,
    actor: AuthenticatedUser,
  ): Promise<PodRevisionResponseDto> {
    const { pod, revision } = await this.findRevisionOrThrow(podId, revisionNo);
    if (pod.status === PodDocumentStatus.VOIDED) {
      throw new ConflictException(
        this.error(POD_ERROR_CODES.voided, { podDocumentId: pod.id }),
      );
    }
    return this.runGeneration(revision.id, actor);
  }

  /**
   * Renders one revision. A GENERATED revision is returned unchanged. A render
   * failure keeps the revision as FAILED with a stable code; files are linked
   * only when both exist and the attempt is still the latest one.
   */
  async runGeneration(
    revisionId: string,
    actor: AuthenticatedUser,
  ): Promise<PodRevisionResponseDto> {
    const current = await this.prisma.podRevision.findUnique({
      where: { id: revisionId },
      include: { podDocument: true },
    });
    if (!current) {
      throw new NotFoundException(
        this.error(POD_ERROR_CODES.revisionNotFound, {}),
      );
    }
    if (current.generationStatus === PodGenerationStatus.GENERATED) {
      return this.revisionResponse(revisionId);
    }
    const started = await this.prisma.podRevision.update({
      where: { id: revisionId },
      data: { generationAttempt: { increment: 1 } },
      select: { generationAttempt: true },
    });
    const attempt: number = started.generationAttempt;
    const baseName = `${current.podDocument.podNumber}-R${current.revisionNo}`;
    const directory = resolve(
      this.storageRoot,
      POD_STORAGE_DIR,
      current.podDocumentId,
      `r${current.revisionNo}-a${attempt}`,
    );
    const payloadPath = join(directory, 'payload.json');
    const pdfPath = join(directory, `${baseName}.pdf`);
    const xlsxPath = join(directory, `${baseName}.xlsx`);

    let failureCode: string | null = null;
    let files: {
      pdf: { sha256: string; size: number };
      xlsx: { sha256: string; size: number };
    } | null = null;
    try {
      if (!this.isWithinStorage(directory)) {
        throw new Error('POD storage path escapes the storage root.');
      }
      await mkdir(directory, { recursive: true });
      await writeFile(payloadPath, JSON.stringify(current.renderPayload), {
        encoding: 'utf8',
        flag: 'wx',
      });
      let result: PodRenderResult | undefined;
      try {
        result = await this.renderer.render(payloadPath, pdfPath, xlsxPath);
      } catch {
        failureCode = POD_ERROR_CODES.generationWorkerFailed;
      }
      if (result?.status === 'ERROR') {
        failureCode = result.code;
      } else if (result?.status === 'OK') {
        const pdf = await this.fileDigest(pdfPath);
        const xlsx = await this.fileDigest(xlsxPath);
        if (
          pdf.sha256 !== result.pdf.sha256 ||
          xlsx.sha256 !== result.xlsx.sha256
        ) {
          failureCode = POD_ERROR_CODES.generationStorageFailed;
        } else {
          files = { pdf, xlsx };
        }
      }
    } catch {
      failureCode = failureCode ?? POD_ERROR_CODES.generationStorageFailed;
    } finally {
      await rm(payloadPath, { force: true }).catch(() => undefined);
    }

    const finalized = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        'SELECT id FROM pod_revisions WHERE id = $1 FOR UPDATE',
        revisionId,
      );
      const locked = await tx.podRevision.findUnique({
        where: { id: revisionId },
        select: { generationAttempt: true, generationStatus: true },
      });
      if (
        !locked ||
        locked.generationAttempt !== attempt ||
        locked.generationStatus === PodGenerationStatus.GENERATED
      ) {
        return false;
      }
      if (!files) {
        await tx.podRevision.update({
          where: { id: revisionId },
          data: {
            generationStatus: PodGenerationStatus.FAILED,
            generationErrorCode:
              failureCode ?? POD_ERROR_CODES.generationWorkerFailed,
          },
        });
        await this.audit(
          tx,
          current.podDocumentId,
          PodAuditEventCode.GENERATION_FAILED,
          actor,
          current.revisionNo,
          {
            revisionId,
            attempt,
            code: failureCode ?? POD_ERROR_CODES.generationWorkerFailed,
          },
        );
        return true;
      }
      const pdfFile = await tx.generatedFile.create({
        data: {
          fileType: GeneratedFileType.POD_DELIVERY_ORDER_PDF,
          storagePath: pdfPath,
          fileSha256: files.pdf.sha256,
          mimeType: PDF_MIME,
          fileSizeBytes: BigInt(files.pdf.size),
          status: GeneratedFileStatus.GENERATED,
          generatedById: actor.id,
        },
      });
      const xlsxFile = await tx.generatedFile.create({
        data: {
          fileType: GeneratedFileType.POD_DELIVERY_ORDER_XLSX,
          storagePath: xlsxPath,
          fileSha256: files.xlsx.sha256,
          mimeType: XLSX_MIME,
          fileSizeBytes: BigInt(files.xlsx.size),
          status: GeneratedFileStatus.GENERATED,
          generatedById: actor.id,
        },
      });
      await tx.podRevision.update({
        where: { id: revisionId },
        data: {
          generationStatus: PodGenerationStatus.GENERATED,
          generationErrorCode: null,
          generatedAt: new Date(),
          pdfFileId: pdfFile.id,
          xlsxFileId: xlsxFile.id,
        },
      });
      await this.audit(
        tx,
        current.podDocumentId,
        PodAuditEventCode.GENERATED,
        actor,
        current.revisionNo,
        {
          revisionId,
          attempt,
          pdfFileId: pdfFile.id,
          xlsxFileId: xlsxFile.id,
        },
      );
      return true;
    });

    if (!finalized || !files) {
      // A superseded or failed attempt never leaves files that look current.
      await rm(directory, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
    return this.revisionResponse(revisionId);
  }

  // ---------------------------------------------------------------- archive

  async list(
    query: ListPodDocumentsQueryDto,
  ): Promise<PodDocumentListResponseDto> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const from = parseDateFilter(query.dateFrom);
    const to = parseDateFilter(query.dateTo);
    if (from === false || to === false) {
      throw new BadRequestException(
        this.error(POD_ERROR_CODES.filterInvalid, {
          errors: [
            {
              code: POD_ERROR_CODES.filterInvalid,
              path: from === false ? 'dateFrom' : 'dateTo',
            },
          ],
        }),
      );
    }
    const timeZone = operationalTimeZone();
    const revisionWhere: Record<string, unknown> = {};
    const appointment: Record<string, Date> = {};
    if (from) {
      appointment.gte = zonedMidnightUtc(
        from.year,
        from.month,
        from.day,
        timeZone,
      );
    }
    if (to) {
      const next = new Date(Date.UTC(to.year, to.month - 1, to.day + 1));
      appointment.lt = zonedMidnightUtc(
        next.getUTCFullYear(),
        next.getUTCMonth() + 1,
        next.getUTCDate(),
        timeZone,
      );
    }
    if (from || to) {
      revisionWhere.appointmentAt = appointment;
    }
    const isa = query.isaId?.trim();
    if (isa) {
      revisionWhere.isaId = { contains: isa };
    }
    const containerNo = query.containerNo?.trim().toUpperCase();
    if (containerNo) {
      revisionWhere.containers = {
        some: { containerNo: { contains: containerNo } },
      };
    }
    const fba = query.fbaShipmentId?.trim().toUpperCase();
    if (fba) {
      revisionWhere.lines = { some: { fbaShipmentId: { contains: fba } } };
    }
    const where: Record<string, unknown> = {};
    const podNumber = query.podNumber?.trim();
    if (podNumber) {
      where.podNumber = { contains: podNumber, mode: 'insensitive' };
    }
    if (query.fulfillmentCenterId) {
      where.fulfillmentCenterId = query.fulfillmentCenterId;
    }
    if (query.status && query.status !== 'all') {
      where.status = query.status;
    }
    if (Object.keys(revisionWhere).length) {
      where.currentRevision = { is: revisionWhere };
    }

    const [total, records] = await Promise.all([
      this.db().podDocument.count({ where }),
      this.db().podDocument.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          fulfillmentCenter: { select: { id: true, code: true } },
          currentRevision: {
            include: {
              containers: {
                orderBy: { position: 'asc' },
                select: { containerNo: true },
              },
            },
          },
        },
      }),
    ]);
    return {
      total,
      page,
      pageSize,
      items: records.map((record) => ({
        id: record.id,
        podNumber: record.podNumber,
        status: record.status,
        fulfillmentCenter: {
          id: record.fulfillmentCenter.id,
          code: record.fulfillmentCenter.code,
        },
        currentRevisionNo: record.currentRevisionNo,
        isaId: record.currentRevision?.isaId ?? null,
        appointmentAt:
          record.currentRevision?.appointmentAt.toISOString() ?? null,
        deliveryDateText: record.currentRevision?.deliveryDateText ?? null,
        totals: record.currentRevision
          ? {
              pallets: record.currentRevision.totalPallets,
              cartons: record.currentRevision.totalCartons,
            }
          : null,
        generationStatus: record.currentRevision?.generationStatus ?? null,
        containerNos:
          record.currentRevision?.containers.map((c) => c.containerNo) ?? [],
        createdAt: record.createdAt.toISOString(),
        voidedAt: record.voidedAt?.toISOString() ?? null,
      })),
    };
  }

  async detail(podId: string): Promise<PodDocumentDetailResponseDto> {
    const base = await this.documentResponse(podId);
    const [revisions, auditEvents, printEvents] = await Promise.all([
      this.db().podRevision.findMany({
        where: { podDocumentId: podId },
        orderBy: { revisionNo: 'asc' },
        include: { pdfFile: true, xlsxFile: true },
      }),
      this.db().podAuditEvent.findMany({
        where: { podDocumentId: podId },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      }),
      this.db().podPrintEvent.findMany({
        where: { podDocumentId: podId },
        orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      ...base,
      revisions: revisions.map((revision) => this.toRevisionSummary(revision)),
      auditEvents: auditEvents.map(
        (event): PodAuditEventDto => ({
          id: event.id,
          eventCode: event.eventCode,
          revisionNo: event.revisionNo,
          details: event.details ?? null,
          actorUserId: event.actorUserId,
          actorDisplaySnapshot: event.actorDisplaySnapshot,
          occurredAt: event.occurredAt.toISOString(),
        }),
      ),
      printEvents: printEvents.map(
        (event): PodPrintEventDto => ({
          id: event.id,
          revisionNo: event.revisionNo,
          actorUserId: event.actorUserId,
          actorDisplaySnapshot: event.actorDisplaySnapshot,
          requestedAt: event.requestedAt.toISOString(),
        }),
      ),
    };
  }

  async revision(
    podId: string,
    revisionNo: number,
  ): Promise<PodRevisionResponseDto> {
    const { revision } = await this.findRevisionOrThrow(podId, revisionNo);
    return this.revisionResponse(revision.id);
  }

  /** Original bytes of the chosen revision; the download is audited. */
  async download(
    podId: string,
    revisionNo: number,
    kind: 'PDF' | 'XLSX',
    actor: AuthenticatedUser,
  ): Promise<PodFileDownload> {
    const { revision } = await this.findRevisionOrThrow(podId, revisionNo);
    const file = await this.readRevisionFile(revision, kind);
    await this.audit(
      this.db(),
      podId,
      kind === 'PDF'
        ? PodAuditEventCode.PDF_DOWNLOADED
        : PodAuditEventCode.XLSX_DOWNLOADED,
      actor,
      revisionNo,
      { revisionId: revision.id },
    );
    return file;
  }

  /** Records a print request and returns the exact stored PDF bytes. */
  async print(
    podId: string,
    revisionNo: number,
    actor: AuthenticatedUser,
  ): Promise<PodFileDownload> {
    const { pod, revision } = await this.findRevisionOrThrow(podId, revisionNo);
    if (pod.status === PodDocumentStatus.VOIDED) {
      throw new ConflictException(
        this.error(POD_ERROR_CODES.voided, { podDocumentId: pod.id }),
      );
    }
    const file = await this.readRevisionFile(revision, 'PDF');
    await this.prisma.$transaction(async (tx) => {
      await tx.podPrintEvent.create({
        data: {
          podDocumentId: pod.id,
          revisionId: revision.id,
          revisionNo,
          actorUserId: actor.id,
          actorDisplaySnapshot: this.actorDisplay(actor),
        },
      });
      await this.audit(
        tx,
        pod.id,
        PodAuditEventCode.PRINT_REQUESTED,
        actor,
        revisionNo,
        { revisionId: revision.id },
      );
    });
    return file;
  }

  async void(
    podId: string,
    reasonInput: unknown,
    actor: AuthenticatedUser,
  ): Promise<PodDocumentResponseDto> {
    const reason = normalizeVoidReason(reasonInput);
    if (reason === null || reason === false) {
      const code =
        reason === null
          ? POD_ERROR_CODES.voidReasonRequired
          : POD_ERROR_CODES.voidReasonInvalid;
      throw new BadRequestException(
        this.error(code, { errors: [{ code, path: 'reason' }] }),
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        'SELECT id FROM pod_documents WHERE id = $1 FOR UPDATE',
        podId,
      );
      const pod = await tx.podDocument.findUnique({ where: { id: podId } });
      if (!pod) {
        throw new NotFoundException(this.error(POD_ERROR_CODES.notFound, {}));
      }
      if (pod.status === PodDocumentStatus.VOIDED) {
        throw new ConflictException(
          this.error(POD_ERROR_CODES.voided, { podDocumentId: pod.id }),
        );
      }
      await tx.podDocument.update({
        where: { id: podId },
        data: {
          status: PodDocumentStatus.VOIDED,
          voidReason: reason,
          voidedById: actor.id,
          voidedAt: new Date(),
        },
      });
      await this.audit(
        tx,
        podId,
        PodAuditEventCode.VOIDED,
        actor,
        pod.currentRevisionNo,
        { reasonLength: reason.length },
      );
    });
    return this.documentResponse(podId);
  }

  // ---------------------------------------------------------------- internals

  private normalizeOrThrow(dto: SavePodDocumentDto): NormalizedSaveInput {
    const { value, errors } = normalizeSaveInput({
      fulfillmentCenterId: dto.fulfillmentCenterId,
      isaId: dto.isaId,
      appointmentAt: dto.appointmentAt,
      deliveryDateText: dto.deliveryDateText,
      idempotencyKey: dto.idempotencyKey,
      containers: (dto.containers ?? []).map((container) => ({
        containerId: container.containerId,
        palletOverride: container.palletOverride,
        lines: (container.lines ?? []).map((line) => ({
          containerLineId: line.containerLineId,
          overrideFbaShipmentId: line.overrideFbaShipmentId,
          overrideReferenceNo: line.overrideReferenceNo,
          overrideCartons: line.overrideCartons,
          overrideWeightKg: line.overrideWeightKg,
        })),
      })),
    });
    if (!value) {
      throw this.validationError(errors, HttpStatus.BAD_REQUEST);
    }
    return value;
  }

  private validationError(
    errors: PodValidationError[],
    status: HttpStatus,
  ): HttpException {
    return new HttpException(
      this.error(errors[0]?.code ?? POD_ERROR_CODES.filterInvalid, { errors }),
      status,
    );
  }

  /**
   * Loads one container for a Fulfillment Center and checks rule 2: the
   * container has Unloading Completion and at least one line for the FC.
   */
  private async loadEligibleContainer(
    db: Db,
    containerId: string,
    fc: FcRecord,
    excludePodId: string | null,
  ): Promise<{
    containerNo: string;
    systemPallets: number;
    usedPallets: number;
    lines: Array<SourceLine & { shipmentWarnings: PodLineWarningDto[] }>;
  }> {
    const container = await db.container.findUnique({
      where: { id: containerId },
      select: {
        id: true,
        containerNo: true,
        lines: { orderBy: { lineNo: 'asc' } },
        destinations: {
          select: { destinationCode: true, finalPallets: true },
        },
        payContainerLinks: {
          select: { payContainer: { select: { completedAt: true } } },
        },
      },
    });
    if (!container) {
      throw new NotFoundException(
        this.error(POD_ERROR_CODES.containerNotFound, { containerId }),
      );
    }
    const lines = container.lines.filter((line) =>
      matchesFulfillmentCenter(line.destinationCode, fc.code),
    );
    if (lines.length === 0) {
      throw new UnprocessableEntityException(
        this.error(POD_ERROR_CODES.containerNoLinesForFc, {
          containerId,
          fulfillmentCenterId: fc.id,
        }),
      );
    }
    const unloaded = container.payContainerLinks.some(
      (link) => link.payContainer?.completedAt,
    );
    if (!unloaded) {
      throw new UnprocessableEntityException(
        this.error(POD_ERROR_CODES.containerNotUnloaded, { containerId }),
      );
    }
    const systemPallets = container.destinations
      .filter((d) => matchesFulfillmentCenter(d.destinationCode, fc.code))
      .reduce((sum, d) => sum + d.finalPallets, 0);
    const used = await db.podRevisionContainer.findMany({
      where: {
        containerId,
        revision: {
          currentOf: {
            is: {
              status: PodDocumentStatus.ACTIVE,
              fulfillmentCenterId: fc.id,
              ...(excludePodId ? { id: { not: excludePodId } } : {}),
            },
          },
        },
      },
      select: { palletCount: true },
    });
    return {
      containerNo: container.containerNo,
      systemPallets,
      usedPallets: used.reduce(
        (sum: number, row: { palletCount: number }) => sum + row.palletCount,
        0,
      ),
      lines: lines.map((line) => {
        const shipmentWarnings = this.shipmentWarnings(line.shipmentWarnings);
        return {
          id: line.id,
          lineNo: line.lineNo,
          fbaShipmentId: line.fbaShipmentId ?? null,
          referenceNo: line.referenceNo ?? null,
          cartons: line.cartons ?? null,
          weightKg: line.weightKg === null ? null : line.weightKg.toString(),
          shipmentWarningCodes: shipmentWarnings.map((w) => w.code),
          shipmentWarnings,
        };
      }),
    };
  }

  /** FBA → POD numbers of other non-voided PODs whose current revision has it. */
  private async fbaOnOtherPods(
    db: Db,
    fbaIds: string[],
    excludePodId: string | null,
  ): Promise<Map<string, string[]>> {
    const unique = [...new Set(fbaIds)];
    const result = new Map<string, string[]>();
    if (unique.length === 0) {
      return result;
    }
    const rows = await db.podRevisionLine.findMany({
      where: {
        fbaShipmentId: { in: unique },
        revision: {
          currentOf: {
            is: {
              status: PodDocumentStatus.ACTIVE,
              ...(excludePodId ? { id: { not: excludePodId } } : {}),
            },
          },
        },
      },
      select: {
        fbaShipmentId: true,
        revision: { select: { podDocument: { select: { podNumber: true } } } },
      },
    });
    for (const row of rows) {
      const numbers = result.get(row.fbaShipmentId) ?? [];
      const podNumber = row.revision.podDocument.podNumber;
      if (!numbers.includes(podNumber)) {
        numbers.push(podNumber);
      }
      result.set(row.fbaShipmentId, numbers.sort());
    }
    return result;
  }

  private async buildDraft(
    tx: Db,
    input: NormalizedSaveInput,
    fc: FcRecord,
    excludePodId: string | null,
  ): Promise<RevisionContainerDraft[]> {
    const draft: RevisionContainerDraft[] = [];
    const errors: PodValidationError[] = [];
    for (const [ci, selection] of input.containers.entries()) {
      const eligible = await this.loadEligibleContainer(
        tx,
        selection.containerId,
        fc,
        excludePodId,
      );
      const sourceById = new Map(eligible.lines.map((line) => [line.id, line]));
      const lines: ResolvedLine[] = [];
      for (const [li, lineInput] of selection.lines.entries()) {
        const path = `containers.${ci}.lines.${li}`;
        const source = sourceById.get(lineInput.containerLineId);
        if (!source) {
          throw new UnprocessableEntityException(
            this.error(POD_ERROR_CODES.lineNotInContainerFc, {
              errors: [
                {
                  code: POD_ERROR_CODES.lineNotInContainerFc,
                  path: `${path}.containerLineId`,
                },
              ],
            }),
          );
        }
        const resolved = resolveLine(source, lineInput, path);
        errors.push(...resolved.errors);
        lines.push(resolved.line);
      }
      draft.push({
        containerId: selection.containerId,
        containerNo: eligible.containerNo,
        systemPallets: eligible.systemPallets,
        usedPallets: eligible.usedPallets,
        palletOverride: selection.palletOverride,
        lines,
      });
    }
    if (errors.length) {
      throw this.validationError(errors, HttpStatus.BAD_REQUEST);
    }
    const otherPods = await this.fbaOnOtherPods(
      tx,
      draft.flatMap((container) => container.lines.map((l) => l.fbaShipmentId)),
      excludePodId,
    );
    for (const container of draft) {
      for (const line of container.lines) {
        const podNumbers = otherPods.get(line.fbaShipmentId);
        if (podNumbers?.length) {
          line.warnings.push({
            code: POD_WARNING_CODES.fbaOnOtherPod,
            podNumbers,
          });
        }
      }
    }
    return draft;
  }

  private async insertRevision(
    tx: Db,
    podId: string,
    revisionNo: number,
    input: NormalizedSaveInput,
    fc: FcRecord,
    draft: RevisionContainerDraft[],
    actor: AuthenticatedUser,
  ): Promise<string> {
    const address = fulfillmentCenterAddressSnapshot(
      podPrintAddress(fc),
      fc.code,
    );
    const deliveryDateText =
      input.deliveryDateText ?? operationalUsDateTimeText(input.appointmentAt);
    const totals = revisionTotals(draft);
    const revision = await tx.podRevision.create({
      data: {
        podDocumentId: podId,
        revisionNo,
        idempotencyKey: input.idempotencyKey,
        fulfillmentCenterCode: fc.code,
        fulfillmentCenterAddress: address,
        isaId: input.isaId,
        appointmentAt: input.appointmentAt,
        deliveryDateText,
        deliveryDateTextIsDefault: input.deliveryDateText === null,
        totalPallets: totals.pallets,
        totalCartons: totals.cartons,
        warnings: json(revisionWarnings(draft)),
        renderPayload: json(
          renderPayload({
            fulfillmentCenterCode: fc.code,
            fulfillmentCenterAddress: address,
            isaId: input.isaId,
            deliveryDateText,
            containers: draft,
          }),
        ),
        generationStatus: PodGenerationStatus.QUEUED,
        createdById: actor.id,
      },
    });
    for (const [position, container] of draft.entries()) {
      const revisionContainer = await tx.podRevisionContainer.create({
        data: {
          revisionId: revision.id,
          position,
          containerId: container.containerId,
          containerNo: container.containerNo,
          systemPallets: container.systemPallets,
          usedPallets: container.usedPallets,
          defaultPallets: defaultPallets(
            container.systemPallets,
            container.usedPallets,
          ),
          palletOverride: container.palletOverride,
          palletCount: palletCount(container),
        },
      });
      await tx.podRevisionLine.createMany({
        data: container.lines.map((line, linePosition) => ({
          revisionId: revision.id,
          revisionContainerId: revisionContainer.id,
          position: linePosition,
          containerLineId: line.containerLineId,
          sourceLineNo: line.sourceLineNo,
          sourceFbaShipmentId: line.source.fbaShipmentId,
          sourceReferenceNo: line.source.referenceNo,
          sourceCartons: line.source.cartons,
          sourceWeightKg: line.source.weightKg,
          overrideFbaShipmentId: line.override.fbaShipmentId,
          overrideReferenceNo: line.override.referenceNo,
          overrideCartons: line.override.cartons,
          overrideWeightKg: line.override.weightKg,
          fbaShipmentId: line.fbaShipmentId,
          referenceNo: line.referenceNo,
          cartons: line.cartons,
          weightKg: line.weightKg,
          warnings: json(line.warnings),
        })),
      });
    }
    return revision.id;
  }

  /** Outbox row written in the save transaction; dispatched after commit. */
  private async recordGenerationJob(
    tx: Db,
    revisionId: string,
    actor: AuthenticatedUser,
  ): Promise<string | null> {
    if (!this.asyncJobs.isEnabled()) {
      return null;
    }
    const jobId = randomUUID();
    await tx.asyncJob.create({
      data: {
        id: jobId,
        jobType: AsyncJobType.POD_DOCUMENT_GENERATION,
        status: AsyncJobStatus.QUEUED,
        queueName: this.asyncJobs.getQueueName(),
        targetType: POD_ASYNC_TARGET_TYPE,
        targetId: revisionId,
        idempotencyKey: `${AsyncJobType.POD_DOCUMENT_GENERATION}:${POD_ASYNC_TARGET_TYPE}:${revisionId}`,
        actorUserId: actor.id,
        maxAttempts: 1,
        metadata: json({
          actor: {
            id: actor.id,
            email: actor.email,
            name: actor.name,
            roles: actor.roles,
          },
        }),
      },
    });
    return jobId;
  }

  private async dispatchGeneration(
    jobId: string | null,
    revisionId: string,
    actor: AuthenticatedUser,
  ): Promise<void> {
    if (!jobId) {
      return;
    }
    try {
      await this.asyncJobs.dispatchRecordedJob({
        asyncJobId: jobId,
        jobType: AsyncJobType.POD_DOCUMENT_GENERATION,
        targetType: POD_ASYNC_TARGET_TYPE,
        targetId: revisionId,
        actor,
      });
    } catch {
      // The revision is committed as QUEUED; the generate endpoint retries.
      this.logger.warn(`POD generation job ${jobId} could not be queued.`);
    }
  }

  private async findByIdempotencyKey(key: string): Promise<{
    podDocumentId: string;
    revisionNo: number;
  } | null> {
    return this.db().podRevision.findUnique({
      where: { idempotencyKey: key },
      select: { podDocumentId: true, revisionNo: true },
    });
  }

  private async replayCreate(existing: {
    podDocumentId: string;
    revisionNo: number;
  }): Promise<PodDocumentResponseDto> {
    if (existing.revisionNo !== 1) {
      throw new ConflictException(
        this.error(POD_ERROR_CODES.idempotencyKeyReused, {}),
      );
    }
    return this.documentResponse(existing.podDocumentId);
  }

  private async findFcOrThrow(db: Db, id: string): Promise<FcRecord> {
    const fc = await db.fulfillmentCenter.findUnique({ where: { id } });
    if (!fc) {
      throw new NotFoundException(
        this.error(POD_ERROR_CODES.fcNotFound, { fulfillmentCenterId: id }),
      );
    }
    return fc;
  }

  private async findRevisionOrThrow(
    podId: string,
    revisionNo: number,
  ): Promise<{ pod: PodDocumentRecord; revision: RevisionWithFiles }> {
    const pod = await this.db().podDocument.findUnique({
      where: { id: podId },
    });
    if (!pod) {
      throw new NotFoundException(this.error(POD_ERROR_CODES.notFound, {}));
    }
    const revision = await this.db().podRevision.findUnique({
      where: {
        podDocumentId_revisionNo: { podDocumentId: podId, revisionNo },
      },
      include: { pdfFile: true, xlsxFile: true },
    });
    if (!revision) {
      throw new NotFoundException(
        this.error(POD_ERROR_CODES.revisionNotFound, { revisionNo }),
      );
    }
    return { pod, revision };
  }

  private async readRevisionFile(
    revision: RevisionWithFiles,
    kind: 'PDF' | 'XLSX',
  ): Promise<PodFileDownload> {
    const file = kind === 'PDF' ? revision.pdfFile : revision.xlsxFile;
    if (
      revision.generationStatus !== PodGenerationStatus.GENERATED ||
      !file ||
      file.status !== GeneratedFileStatus.GENERATED
    ) {
      throw new ConflictException(
        this.error(POD_ERROR_CODES.revisionNotGenerated, {
          revisionNo: revision.revisionNo,
          generationStatus: revision.generationStatus,
        }),
      );
    }
    const path = resolve(file.storagePath);
    if (!this.isWithinStorage(path)) {
      throw this.fileMissing(file.id);
    }
    try {
      const fileStat = await stat(path);
      if (!fileStat.isFile()) {
        throw new Error('not a file');
      }
      const buffer = await readFile(path);
      if (
        file.fileSha256 &&
        createHash('sha256').update(buffer).digest('hex') !== file.fileSha256
      ) {
        throw new Error('hash mismatch');
      }
      return {
        buffer,
        filename: path.slice(path.lastIndexOf(sep) + 1),
        mimeType: file.mimeType ?? 'application/octet-stream',
        sizeBytes: buffer.length,
      };
    } catch {
      throw this.fileMissing(file.id);
    }
  }

  private fileMissing(generatedFileId: string): InternalServerErrorException {
    return new InternalServerErrorException(
      this.error(POD_ERROR_CODES.fileMissing, { generatedFileId }),
    );
  }

  private async documentResponse(
    podId: string,
  ): Promise<PodDocumentResponseDto> {
    const pod = await this.db().podDocument.findUnique({
      where: { id: podId },
      include: documentInclude,
    });
    if (!pod) {
      throw new NotFoundException(this.error(POD_ERROR_CODES.notFound, {}));
    }
    return {
      id: pod.id,
      podNumber: pod.podNumber,
      status: pod.status,
      fulfillmentCenter: {
        id: pod.fulfillmentCenter.id,
        code: pod.fulfillmentCenter.code,
        active: pod.fulfillmentCenter.active,
      },
      currentRevisionNo: pod.currentRevisionNo,
      voidReason: pod.voidReason ?? null,
      voidedById: pod.voidedById ?? null,
      voidedAt: pod.voidedAt?.toISOString() ?? null,
      createdById: pod.createdById ?? null,
      createdAt: pod.createdAt.toISOString(),
      updatedAt: pod.updatedAt.toISOString(),
      currentRevision: pod.currentRevision
        ? this.toRevisionResponse(pod.currentRevision)
        : null,
    };
  }

  private async revisionResponse(
    revisionId: string,
  ): Promise<PodRevisionResponseDto> {
    const revision = await this.db().podRevision.findUnique({
      where: { id: revisionId },
      include: revisionInclude,
    });
    if (!revision) {
      throw new NotFoundException(
        this.error(POD_ERROR_CODES.revisionNotFound, {}),
      );
    }
    return this.toRevisionResponse(revision);
  }

  private toRevisionSummary(
    revision: RevisionWithFiles,
  ): PodRevisionSummaryDto {
    const files: PodRevisionFileDto[] = [];
    if (revision.generationStatus === PodGenerationStatus.GENERATED) {
      for (const [kind, file] of [
        ['PDF', revision.pdfFile],
        ['XLSX', revision.xlsxFile],
      ] as const) {
        if (file) {
          files.push({
            kind,
            generatedFileId: file.id,
            sha256: file.fileSha256 ?? null,
            sizeBytes:
              file.fileSizeBytes === null || file.fileSizeBytes === undefined
                ? null
                : Number(file.fileSizeBytes),
            mimeType: file.mimeType ?? null,
          });
        }
      }
    }
    return {
      id: revision.id,
      revisionNo: revision.revisionNo,
      isaId: revision.isaId,
      appointmentAt: revision.appointmentAt.toISOString(),
      deliveryDateText: revision.deliveryDateText,
      deliveryDateTextIsDefault: revision.deliveryDateTextIsDefault,
      fulfillmentCenterSnapshot: {
        code: revision.fulfillmentCenterCode,
        address: revision.fulfillmentCenterAddress,
      },
      totals: {
        pallets: revision.totalPallets,
        cartons: revision.totalCartons,
      },
      warnings: Array.isArray(revision.warnings) ? revision.warnings : [],
      generationStatus: revision.generationStatus,
      generationErrorCode: revision.generationErrorCode ?? null,
      generatedAt: revision.generatedAt?.toISOString() ?? null,
      files,
      createdById: revision.createdById ?? null,
      createdAt: revision.createdAt.toISOString(),
    };
  }

  private toRevisionResponse(revision: RevisionRecord): PodRevisionResponseDto {
    const decimal = (value: { toString(): string } | null) =>
      value === null ? null : value.toString();
    return {
      ...this.toRevisionSummary(revision),
      podDocumentId: revision.podDocumentId,
      containers: (revision.containers ?? []).map((container) => ({
        containerId: container.containerId,
        containerNo: container.containerNo,
        position: container.position,
        systemPallets: container.systemPallets,
        usedPallets: container.usedPallets,
        defaultPallets: container.defaultPallets,
        palletOverride: container.palletOverride ?? null,
        palletCount: container.palletCount,
        lines: (container.lines ?? []).map((line) => ({
          containerLineId: line.containerLineId,
          lineNo: line.sourceLineNo,
          position: line.position,
          source: {
            fbaShipmentId: line.sourceFbaShipmentId ?? null,
            referenceNo: line.sourceReferenceNo ?? null,
            cartons: line.sourceCartons ?? null,
            weightKg: decimal(line.sourceWeightKg),
          },
          override: {
            fbaShipmentId: line.overrideFbaShipmentId ?? null,
            referenceNo: line.overrideReferenceNo ?? null,
            cartons: line.overrideCartons ?? null,
            weightKg: decimal(line.overrideWeightKg),
          },
          fbaShipmentId: line.fbaShipmentId,
          referenceNo: line.referenceNo ?? null,
          cartons: line.cartons,
          weightKg: decimal(line.weightKg),
          warnings: Array.isArray(line.warnings)
            ? (line.warnings as unknown as PodLineWarningDto[])
            : [],
        })),
      })),
    };
  }

  private shipmentWarnings(value: unknown): PodLineWarningDto[] {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .filter(
        (item): item is Record<string, unknown> & { code: string } =>
          item !== null &&
          typeof item === 'object' &&
          typeof (item as { code?: unknown }).code === 'string',
      )
      .map((item) => ({
        code: item.code,
        ...(typeof item.field === 'string' ? { field: item.field } : {}),
        // FILE-UPLOAD-04: merged rows of a MERGED_CELL_VALUE_* warning.
        ...(Number.isSafeInteger(item.mergedFirstRow)
          ? { mergedFirstRow: item.mergedFirstRow as number }
          : {}),
        ...(Number.isSafeInteger(item.mergedLastRow)
          ? { mergedLastRow: item.mergedLastRow as number }
          : {}),
      }));
  }

  private async audit(
    db: Db,
    podDocumentId: string,
    eventCode: PodAuditEventCode,
    actor: AuthenticatedUser,
    revisionNo: number | null,
    details: Record<string, unknown>,
  ): Promise<void> {
    await db.podAuditEvent.create({
      data: {
        podDocumentId,
        eventCode,
        revisionNo,
        details: json(details),
        actorUserId: actor.id,
        actorDisplaySnapshot: this.actorDisplay(actor),
      },
    });
  }

  private actorDisplay(actor: AuthenticatedUser): string {
    return actor.name ?? actor.email ?? actor.id;
  }

  private async fileDigest(
    path: string,
  ): Promise<{ sha256: string; size: number }> {
    const buffer = await readFile(path);
    return {
      sha256: createHash('sha256').update(buffer).digest('hex'),
      size: buffer.length,
    };
  }

  private isWithinStorage(path: string): boolean {
    const resolved = resolve(path);
    return resolved.startsWith(`${this.storageRoot}${sep}`);
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      error !== null &&
      typeof error === 'object' &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }

  private error(code: string, details: Record<string, unknown>) {
    return { code, message: code, details };
  }

  private db(): PrismaService {
    return this.prisma;
  }
}
