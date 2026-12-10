import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Request bodies only check types and generous length bounds. The business
 * rules (code format, address length, postal code) are enforced by the
 * service so each failure returns its own stable code.
 */
export class CreateFulfillmentCenterDto {
  @IsString()
  @MaxLength(100)
  code!: string;

  @IsString()
  @MaxLength(1000)
  address!: string;

  @IsString()
  @MaxLength(100)
  postalCode!: string;
}

export class UpdateFulfillmentCenterDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  postalCode?: string;
}

export const FC_ACTIVE_FILTERS = ['all', 'active', 'inactive'] as const;
export type FcActiveFilter = (typeof FC_ACTIVE_FILTERS)[number];

export class ListFulfillmentCentersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn(FC_ACTIVE_FILTERS)
  status?: FcActiveFilter;
}

export interface FulfillmentCenterResponseDto {
  id: string;
  code: string;
  address: string;
  postalCode: string;
  printAddress: string;
  active: boolean;
  source: string;
  importId: string | null;
  createdById: string | null;
  updatedById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FulfillmentCenterListResponseDto {
  items: FulfillmentCenterResponseDto[];
  total: number;
}

export interface FulfillmentCenterDeleteResponseDto {
  id: string;
  code: string;
  deleted: true;
}

export interface FulfillmentCenterAuditEventResponseDto {
  id: string;
  eventCode: string;
  fulfillmentCenterId: string | null;
  codeSnapshot: string | null;
  importId: string | null;
  before: unknown;
  after: unknown;
  actorUserId: string | null;
  actorDisplaySnapshot: string;
  occurredAt: string;
}

export interface FcImportPreviewRowDto {
  rowNo: number;
  code: string;
  address: string;
  postalCode: string | null;
  status: string;
  resultCode: string;
  existingId: string | null;
}

/** Confirmed results carry only FC codes and counts (no addresses). */
export interface FcImportResultRowDto {
  rowNo: number;
  code: string;
  status: string;
  resultCode: string;
}

export interface FcImportCountsDto {
  rowCount: number;
  newCount: number;
  sameCount: number;
  conflictCount: number;
  invalidCount: number;
}

export interface FulfillmentCenterImportResponseDto {
  id: string;
  status: 'PREVIEWED' | 'CONFIRMED';
  originalFilename: string;
  fileSha256: string;
  fileSizeBytes: number;
  counts: FcImportCountsDto;
  createdCount: number;
  createdCodes: string[];
  previewRows: FcImportPreviewRowDto[];
  resultRows: FcImportResultRowDto[];
  alreadyConfirmed: boolean;
  uploadedById: string | null;
  confirmedById: string | null;
  confirmedAt: string | null;
  createdAt: string;
}
