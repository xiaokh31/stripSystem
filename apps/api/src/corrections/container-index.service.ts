import { Injectable } from '@nestjs/common';
import {
  ContainerIndexItemDto,
  ContainerIndexListResponseDto,
  ContainerIndexQueryDto,
} from './dto/container-index.dto';
import {
  containerMatchFields,
  escapeSqlLikePattern,
  fbaSearchTerm,
  normalizeContainerSearchValue,
} from '../common/container-search';
import { compareContainerOrder } from '../common/container-ordering';
import { effectiveContainerStatusFromAggregate } from '../common/container-lifecycle';
import { PrismaService } from '../prisma/prisma.service';

interface ContainerIndexRow {
  containerId: string;
  containerNo: string;
  isConsolidated: boolean;
  storedStatus: string;
  createdAt: Date | string;
  totalPallets: number;
  activeTotalPallets: number;
  effectiveLoadedPallets: number;
  loadedPallets: number;
  adjustedOutPallets: number;
  cancelledPallets: number;
  remainingPallets: number;
  hasLoadingSignal: boolean;
  hasGeneratedLabels: boolean;
  hasGeneratedReport: boolean;
  containerNoMatched?: boolean | null;
  fbaMatched?: boolean | null;
  matchedFbaShipmentIds?: string[] | null;
  matchedFbaShipmentCount?: number | null;
}

@Injectable()
export class ContainerIndexService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    query: ContainerIndexQueryDto,
  ): Promise<ContainerIndexListResponseDto> {
    const normalizedSearch = normalizeContainerSearchValue(
      query.containerNo ?? '',
    );
    const searchPattern = normalizedSearch
      ? `%${escapeSqlLikePattern(normalizedSearch)}%`
      : '';
    // WEB-OPS-10: `containerNo` means "container number or FBA Shipment ID".
    // The FBA CTE is gated by a bound boolean, so below 4 normalized
    // characters PostgreSQL never scans container lines (One-Time Filter).
    const fbaTerm = fbaSearchTerm(query.containerNo ?? '');
    const fbaPattern = fbaTerm ? `%${escapeSqlLikePattern(fbaTerm)}%` : '';
    const consolidated =
      query.consolidated === undefined ? null : query.consolidated === 'true';
    const rows = await this.prisma.$queryRaw<ContainerIndexRow[]>`
      WITH fba_match AS (
        SELECT
          l."container_id" AS "containerId",
          COUNT(DISTINCT l."fba_shipment_id")::int AS "matchedFbaShipmentCount",
          (ARRAY_AGG(DISTINCT l."fba_shipment_id" ORDER BY l."fba_shipment_id"))[1:3] AS "matchedFbaShipmentIds"
        FROM "container_lines" AS l
        WHERE ${fbaTerm !== null}
          AND l."fba_shipment_id" IS NOT NULL
          AND REGEXP_REPLACE(UPPER(l."fba_shipment_id"), '\\s', '', 'g') LIKE ${fbaPattern} ESCAPE '\\'
        GROUP BY l."container_id"
      )
      SELECT
        c."id" AS "containerId",
        c."container_no" AS "containerNo",
        c."is_consolidated" AS "isConsolidated",
        c."status"::text AS "storedStatus",
        c."created_at" AS "createdAt",
        LOWER(c."container_no") LIKE ${searchPattern} ESCAPE '\\' AS "containerNoMatched",
        fm."containerId" IS NOT NULL AS "fbaMatched",
        fm."matchedFbaShipmentIds" AS "matchedFbaShipmentIds",
        fm."matchedFbaShipmentCount" AS "matchedFbaShipmentCount",
        COUNT(p."id")::int AS "totalPallets",
        COUNT(p."id") FILTER (
          WHERE p."status" NOT IN ('ADJUSTED_OUT', 'CANCELLED')
        )::int AS "activeTotalPallets",
        COUNT(p."id") FILTER (WHERE p."status" = 'LOADED')::int AS "loadedPallets",
        COUNT(p."id") FILTER (
          WHERE p."status" NOT IN ('ADJUSTED_OUT', 'CANCELLED')
            AND (p."status" = 'LOADED' OR p."loaded_at" IS NOT NULL)
        )::int AS "effectiveLoadedPallets",
        COUNT(p."id") FILTER (WHERE p."status" = 'ADJUSTED_OUT')::int AS "adjustedOutPallets",
        COUNT(p."id") FILTER (WHERE p."status" = 'CANCELLED')::int AS "cancelledPallets",
        COUNT(p."id") FILTER (
          WHERE p."status" NOT IN ('LOADED', 'ADJUSTED_OUT', 'CANCELLED')
        )::int AS "remainingPallets",
        COALESCE(
          BOOL_OR(
            p."status" NOT IN ('ADJUSTED_OUT', 'CANCELLED')
            AND (p."status" = 'LOADING' OR p."load_job_id" IS NOT NULL)
          ),
          false
        ) AS "hasLoadingSignal",
        EXISTS (
          SELECT 1
          FROM "generated_files" AS report
          WHERE report."container_id" = c."id"
            AND report."file_type" = 'EXCEL_REPORT'
            AND report."status" = 'GENERATED'
        ) AS "hasGeneratedReport",
        EXISTS (
          SELECT 1
          FROM "generated_files" AS label
          WHERE label."container_id" = c."id"
            AND label."file_type" = 'PALLET_LABEL_PDF'
            AND label."status" = 'GENERATED'
        ) AS "hasGeneratedLabels"
      FROM "containers" AS c
      LEFT JOIN fba_match AS fm ON fm."containerId" = c."id"
      LEFT JOIN "container_destinations" AS d ON d."container_id" = c."id"
      LEFT JOIN "pallets" AS p ON p."container_destination_id" = d."id"
      WHERE (
          ${normalizedSearch.length === 0}
          OR LOWER(c."container_no") LIKE ${searchPattern} ESCAPE '\\'
          OR fm."containerId" IS NOT NULL
        )
        AND (${consolidated === null} OR c."is_consolidated" = ${consolidated ?? false})
      GROUP BY c."id", c."container_no", c."is_consolidated", c."status", c."created_at",
        fm."containerId", fm."matchedFbaShipmentIds", fm."matchedFbaShipmentCount"
    `;

    const items = rows
      .filter((row) => this.matchesLifecycle(row, query.lifecycleStatus))
      .filter((row) => this.matchesReview(row, query.review))
      .map((row) => this.toItem(row));
    items.sort((left, right) =>
      compareContainerOrder(left, right, query.sort, query.direction),
    );
    return { items };
  }

  private toItem(row: ContainerIndexRow): ContainerIndexItemDto {
    const activeTotalPallets = Number(row.activeTotalPallets);
    const loadedPallets = Number(row.loadedPallets);
    return {
      activeTotalPallets,
      adjustedOutPallets: Number(row.adjustedOutPallets),
      cancelledPallets: Number(row.cancelledPallets),
      containerId: row.containerId,
      containerNo: row.containerNo,
      isConsolidated: Boolean(row.isConsolidated),
      createdAt: new Date(row.createdAt).toISOString(),
      loadedPallets,
      remainingPallets: Number(row.remainingPallets),
      status: effectiveStatus(
        row.storedStatus,
        activeTotalPallets,
        Number(row.effectiveLoadedPallets),
        row.hasLoadingSignal,
      ),
      totalPallets: Number(row.totalPallets),
      ...containerMatchFields(row),
    };
  }

  private matchesLifecycle(
    row: ContainerIndexRow,
    lifecycleStatus: ContainerIndexQueryDto['lifecycleStatus'],
  ): boolean {
    if (!lifecycleStatus) return true;
    return (
      effectiveStatus(
        row.storedStatus,
        Number(row.activeTotalPallets),
        Number(row.effectiveLoadedPallets),
        row.hasLoadingSignal,
      ) === lifecycleStatus
    );
  }

  private matchesReview(
    row: ContainerIndexRow,
    review: ContainerIndexQueryDto['review'],
  ): boolean {
    if (!review) return true;
    if (review === 'MISSING_REPORT') {
      return row.storedStatus !== 'ERROR' && !row.hasGeneratedReport;
    }
    return (
      ['REPORT_GENERATED', 'CORRECTED', 'PARSED'].includes(row.storedStatus) &&
      !row.hasGeneratedLabels
    );
  }
}

function effectiveStatus(
  storedStatus: string,
  activeTotalPallets: number,
  loadedPallets: number,
  hasLoadingSignal: boolean,
): string {
  return effectiveContainerStatusFromAggregate(storedStatus, {
    activePalletCount: activeTotalPallets,
    hasLoadingSignal,
    loadedPalletCount: loadedPallets,
  });
}
