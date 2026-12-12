import { Injectable } from '@nestjs/common';
import { ContainerSuggestionQueryDto } from './dto/container-suggestion-query.dto';
import {
  ContainerSuggestionItemDto,
  ContainerSuggestionListResponseDto,
} from './dto/container-suggestion-response.dto';
import {
  containerMatchFields,
  escapeSqlLikePattern,
  fbaSearchTerm,
  normalizeContainerSearchValue,
} from '../common/container-search';
import { PrismaService } from '../prisma/prisma.service';

export interface ContainerSuggestionOptions {
  /**
   * WEB-OPS-10: also match `container_lines.fba_shipment_id`. Only the
   * containers page endpoint (`containers.read`) turns this on; the inventory
   * endpoint keeps its original query and response.
   */
  includeFba?: boolean;
}

interface FbaSuggestionRow {
  containerId: string;
  containerNo: string;
  containerNoMatched: boolean;
  fbaMatched: boolean;
  matchedFbaShipmentIds: string[] | null;
  matchedFbaShipmentCount: number | null;
}

@Injectable()
export class ContainerSuggestionsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    query: ContainerSuggestionQueryDto,
    options: ContainerSuggestionOptions = {},
  ): Promise<ContainerSuggestionListResponseDto> {
    const normalizedQuery = normalizeContainerSearchValue(query.query);
    if (!normalizedQuery) {
      return { items: [] };
    }

    const fbaTerm = options.includeFba ? fbaSearchTerm(query.query) : null;
    if (fbaTerm) {
      return {
        items: await this.listWithFba(normalizedQuery, fbaTerm, query.limit),
      };
    }

    const rows = await this.listByContainerNo(normalizedQuery, query.limit);
    if (!options.includeFba) {
      return { items: rows };
    }
    return {
      items: rows.map((row) => ({
        ...row,
        ...containerMatchFields({ containerNoMatched: true }),
      })),
    };
  }

  private listByContainerNo(
    normalizedQuery: string,
    limit: number,
  ): Promise<Array<{ containerId: string; containerNo: string }>> {
    const escapedQuery = escapeSqlLikePattern(normalizedQuery);
    return this.prisma.$queryRaw<
      Array<{ containerId: string; containerNo: string }>
    >`
      SELECT "id" AS "containerId", "container_no" AS "containerNo"
      FROM "containers"
      WHERE LOWER("container_no") LIKE ${`%${escapedQuery}%`} ESCAPE '\\'
      ORDER BY CASE
        WHEN LOWER("container_no") = ${normalizedQuery} THEN 0
        WHEN LOWER("container_no") LIKE ${`${escapedQuery}%`} ESCAPE '\\' THEN 1
        ELSE 2
      END,
      "container_no" ASC,
      "id" ASC
      LIMIT ${limit}
    `;
  }

  /**
   * One bounded query: container-number ranks 0-2 (WEB-OPS-06) first, then
   * FBA-only containers ranked exact (3), prefix (4), substring (5). One row
   * per container; `limit` counts containers, not lines.
   */
  private async listWithFba(
    normalizedQuery: string,
    fbaTerm: string,
    limit: number,
  ): Promise<ContainerSuggestionItemDto[]> {
    const escapedQuery = escapeSqlLikePattern(normalizedQuery);
    const escapedFba = escapeSqlLikePattern(fbaTerm);
    const rows = await this.prisma.$queryRaw<FbaSuggestionRow[]>`
      WITH fba_match AS (
        SELECT
          l."container_id" AS "containerId",
          MIN(
            CASE
              WHEN REGEXP_REPLACE(UPPER(l."fba_shipment_id"), '\\s', '', 'g') = ${fbaTerm} THEN 3
              WHEN REGEXP_REPLACE(UPPER(l."fba_shipment_id"), '\\s', '', 'g') LIKE ${`${escapedFba}%`} ESCAPE '\\' THEN 4
              ELSE 5
            END
          ) AS "fbaRank",
          COUNT(DISTINCT l."fba_shipment_id")::int AS "matchedFbaShipmentCount",
          -- [1:3] = MATCHED_FBA_SHIPMENT_ID_LIMIT (also enforced in Node).
          (ARRAY_AGG(DISTINCT l."fba_shipment_id" ORDER BY l."fba_shipment_id"))[1:3] AS "matchedFbaShipmentIds"
        FROM "container_lines" AS l
        WHERE l."fba_shipment_id" IS NOT NULL
          AND REGEXP_REPLACE(UPPER(l."fba_shipment_id"), '\\s', '', 'g') LIKE ${`%${escapedFba}%`} ESCAPE '\\'
        GROUP BY l."container_id"
      ),
      ranked AS (
        SELECT
          c."id" AS "containerId",
          c."container_no" AS "containerNo",
          LOWER(c."container_no") LIKE ${`%${escapedQuery}%`} ESCAPE '\\' AS "containerNoMatched",
          fm."containerId" IS NOT NULL AS "fbaMatched",
          fm."matchedFbaShipmentIds",
          fm."matchedFbaShipmentCount",
          CASE
            WHEN LOWER(c."container_no") = ${normalizedQuery} THEN 0
            WHEN LOWER(c."container_no") LIKE ${`${escapedQuery}%`} ESCAPE '\\' THEN 1
            WHEN LOWER(c."container_no") LIKE ${`%${escapedQuery}%`} ESCAPE '\\' THEN 2
            ELSE fm."fbaRank"
          END AS "matchRank"
        FROM "containers" AS c
        LEFT JOIN fba_match AS fm ON fm."containerId" = c."id"
        WHERE LOWER(c."container_no") LIKE ${`%${escapedQuery}%`} ESCAPE '\\'
          OR fm."containerId" IS NOT NULL
      )
      SELECT
        "containerId",
        "containerNo",
        "containerNoMatched",
        "fbaMatched",
        "matchedFbaShipmentIds",
        "matchedFbaShipmentCount"
      FROM ranked
      ORDER BY "matchRank" ASC, "containerNo" ASC, "containerId" ASC
      LIMIT ${limit}
    `;

    return rows.map((row) => ({
      containerId: row.containerId,
      containerNo: row.containerNo,
      ...containerMatchFields(row),
    }));
  }
}
