import { Transform, Type } from 'class-transformer';
import {
  Allow,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Request bodies only check structure and ids. Business values (ISA, times,
 * cartons, weight, pallets, overrides) are validated by `pod-rules.ts` so each
 * failure returns its own stable code. Totals are never accepted from the
 * client: an unknown `totals` property is rejected by the global pipe.
 */
export class PodLineSelectionDto {
  @IsString()
  @MaxLength(100)
  containerLineId!: string;

  @Allow()
  overrideFbaShipmentId?: unknown;

  @Allow()
  overrideReferenceNo?: unknown;

  @Allow()
  overrideCartons?: unknown;

  @Allow()
  overrideWeightKg?: unknown;
}

export class PodContainerSelectionDto {
  @IsString()
  @MaxLength(100)
  containerId!: string;

  @Allow()
  palletOverride?: unknown;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PodLineSelectionDto)
  lines!: PodLineSelectionDto[];
}

export class SavePodDocumentDto {
  @IsString()
  @MaxLength(100)
  fulfillmentCenterId!: string;

  @Allow()
  isaId!: unknown;

  @Allow()
  appointmentAt!: unknown;

  @Allow()
  deliveryDateText?: unknown;

  @Allow()
  idempotencyKey!: unknown;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PodContainerSelectionDto)
  containers!: PodContainerSelectionDto[];
}

export class SavePodRevisionDto extends SavePodDocumentDto {
  @Allow()
  expectedRevision!: unknown;
}

export class VoidPodDocumentDto {
  @Allow()
  reason!: unknown;
}

export class PodCandidatesQueryDto {
  @IsString()
  @MaxLength(100)
  fulfillmentCenterId!: string;

  @IsString()
  @MaxLength(100)
  containerNo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  excludePodDocumentId?: string;
}

export const POD_STATUS_FILTERS = ['all', 'ACTIVE', 'VOIDED'] as const;

export class ListPodDocumentsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  podNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fulfillmentCenterId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  containerNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fbaShipmentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  isaId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  dateFrom?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  dateTo?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim().toLowerCase() === 'all'
      ? 'all'
      : typeof value === 'string'
        ? value.trim().toUpperCase()
        : value,
  )
  @IsIn(POD_STATUS_FILTERS)
  status?: (typeof POD_STATUS_FILTERS)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export interface PodLineWarningDto {
  code: string;
  field?: string;
  podNumbers?: string[];
  /** FILE-UPLOAD-04: sheet rows of the merged cell (MERGED_CELL_VALUE_*). */
  mergedFirstRow?: number;
  mergedLastRow?: number;
}

export interface PodCandidateLineDto {
  containerLineId: string;
  lineNo: number;
  fbaShipmentId: string | null;
  referenceNo: string | null;
  cartons: number | null;
  weightKg: string | null;
  warnings: PodLineWarningDto[];
}

export interface PodCandidatesResponseDto {
  container: { id: string; containerNo: string };
  fulfillmentCenter: { id: string; code: string };
  systemPallets: number;
  usedPallets: number;
  defaultPallets: number;
  lines: PodCandidateLineDto[];
}

export interface PodLineValuesDto {
  fbaShipmentId: string | null;
  referenceNo: string | null;
  cartons: number | null;
  weightKg: string | null;
}

export interface PodRevisionLineDto {
  containerLineId: string;
  lineNo: number;
  position: number;
  source: PodLineValuesDto;
  override: PodLineValuesDto;
  fbaShipmentId: string;
  referenceNo: string | null;
  cartons: number;
  weightKg: string | null;
  warnings: PodLineWarningDto[];
}

export interface PodRevisionContainerDto {
  containerId: string;
  containerNo: string;
  position: number;
  systemPallets: number;
  usedPallets: number;
  defaultPallets: number;
  palletOverride: number | null;
  palletCount: number;
  lines: PodRevisionLineDto[];
}

export interface PodRevisionFileDto {
  kind: 'PDF' | 'XLSX';
  generatedFileId: string;
  sha256: string | null;
  sizeBytes: number | null;
  mimeType: string | null;
}

export interface PodRevisionSummaryDto {
  id: string;
  revisionNo: number;
  isaId: string;
  appointmentAt: string;
  deliveryDateText: string;
  deliveryDateTextIsDefault: boolean;
  fulfillmentCenterSnapshot: { code: string; address: string };
  totals: { pallets: number; cartons: number };
  warnings: unknown[];
  generationStatus: string;
  generationErrorCode: string | null;
  generatedAt: string | null;
  files: PodRevisionFileDto[];
  createdById: string | null;
  createdAt: string;
}

export interface PodRevisionResponseDto extends PodRevisionSummaryDto {
  podDocumentId: string;
  containers: PodRevisionContainerDto[];
}

export interface PodDocumentResponseDto {
  id: string;
  podNumber: string;
  status: string;
  fulfillmentCenter: {
    id: string;
    code: string;
    active: boolean;
  };
  currentRevisionNo: number;
  voidReason: string | null;
  voidedById: string | null;
  voidedAt: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
  currentRevision: PodRevisionResponseDto | null;
  generationJobId?: string | null;
}

export interface PodAuditEventDto {
  id: string;
  eventCode: string;
  revisionNo: number | null;
  details: unknown;
  actorUserId: string | null;
  actorDisplaySnapshot: string;
  occurredAt: string;
}

export interface PodPrintEventDto {
  id: string;
  revisionNo: number;
  actorUserId: string | null;
  actorDisplaySnapshot: string;
  requestedAt: string;
}

export interface PodDocumentDetailResponseDto extends PodDocumentResponseDto {
  revisions: PodRevisionSummaryDto[];
  auditEvents: PodAuditEventDto[];
  printEvents: PodPrintEventDto[];
}

export interface PodDocumentListItemDto {
  id: string;
  podNumber: string;
  status: string;
  fulfillmentCenter: { id: string; code: string };
  currentRevisionNo: number;
  isaId: string | null;
  appointmentAt: string | null;
  deliveryDateText: string | null;
  totals: { pallets: number; cartons: number } | null;
  generationStatus: string | null;
  containerNos: string[];
  createdAt: string;
  voidedAt: string | null;
}

export interface PodDocumentListResponseDto {
  items: PodDocumentListItemDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PodFileDownload {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}
