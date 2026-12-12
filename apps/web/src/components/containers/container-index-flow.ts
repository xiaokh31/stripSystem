import type { MessageKey } from "@/lib/i18n/catalog";

export const CONTAINER_INDEX_SORT_FIELDS = [
  "createdAt",
  "containerNo",
  "status",
] as const;
export const CONTAINER_INDEX_SORT_DIRECTIONS = ["asc", "desc"] as const;

export type ContainerIndexSortField =
  (typeof CONTAINER_INDEX_SORT_FIELDS)[number];
export type ContainerIndexSortDirection =
  (typeof CONTAINER_INDEX_SORT_DIRECTIONS)[number];

export interface ContainerIndexFilters {
  containerNo?: string;
  code?: string;
  /** FILE-UPLOAD-03: "true" = consolidated only, "false" = not consolidated. */
  consolidated?: ContainerConsolidatedFilter;
  direction: ContainerIndexSortDirection;
  from?: "dashboard";
  lifecycleStatus?: string;
  review?: string;
  sort: ContainerIndexSortField;
}

export const CONTAINER_CONSOLIDATED_FILTERS = ["true", "false"] as const;
export type ContainerConsolidatedFilter =
  (typeof CONTAINER_CONSOLIDATED_FILTERS)[number];

export type ContainerIndexSearchParams = Record<
  string,
  string | string[] | undefined
>;

const DEFAULT_DIRECTION_BY_FIELD: Record<
  ContainerIndexSortField,
  ContainerIndexSortDirection
> = {
  containerNo: "asc",
  createdAt: "desc",
  status: "asc",
};

export function normalizeContainerIndexFilters(
  searchParams: ContainerIndexSearchParams,
): ContainerIndexFilters {
  const containerNo = firstSearchValue(searchParams.containerNo)?.trim();
  const sort = normalizeSortField(firstSearchValue(searchParams.sort));
  const direction = normalizeSortDirection(
    firstSearchValue(searchParams.direction),
    DEFAULT_DIRECTION_BY_FIELD[sort],
  );
  const lifecycleStatus = firstSearchValue(searchParams.lifecycleStatus);
  const review = firstSearchValue(searchParams.review);
  const from =
    firstSearchValue(searchParams.from) === "dashboard"
      ? ("dashboard" as const)
      : undefined;
  const code = firstSearchValue(searchParams.code);
  const consolidated = firstSearchValue(searchParams.consolidated);

  return {
    ...(containerNo ? { containerNo } : {}),
    ...(CONTAINER_CONSOLIDATED_FILTERS.includes(
      (consolidated ?? "") as ContainerConsolidatedFilter,
    )
      ? { consolidated: consolidated as ContainerConsolidatedFilter }
      : {}),
    ...(from && code ? { code, from } : {}),
    ...(CONTAINER_LIFECYCLE_FILTERS.includes(
      (lifecycleStatus ?? "") as (typeof CONTAINER_LIFECYCLE_FILTERS)[number],
    )
      ? { lifecycleStatus }
      : {}),
    ...(CONTAINER_REVIEW_FILTERS.includes(
      (review ?? "") as (typeof CONTAINER_REVIEW_FILTERS)[number],
    )
      ? { review }
      : {}),
    direction,
    sort,
  };
}

export function containerIndexHref(filters: ContainerIndexFilters): string {
  const params = new URLSearchParams();
  if (filters.containerNo) params.set("containerNo", filters.containerNo);
  if (filters.lifecycleStatus) {
    params.set("lifecycleStatus", filters.lifecycleStatus);
  }
  if (filters.review) params.set("review", filters.review);
  if (filters.consolidated) params.set("consolidated", filters.consolidated);
  if (filters.from && filters.code) {
    params.set("from", filters.from);
    params.set("code", filters.code);
  }
  params.set("sort", filters.sort);
  params.set("direction", filters.direction);
  return `/containers?${params.toString()}`;
}

/** WEB-OPS-12: the list URL to return to; the default list state has no query. */
export function containerIndexReturnHref(filters: ContainerIndexFilters): string {
  const href = containerIndexHref(filters);
  return href === containerIndexHref(normalizeContainerIndexFilters({}))
    ? "/containers"
    : href;
}

const CONTAINER_LIFECYCLE_FILTERS = [
  "PARSED",
  "REPORT_GENERATED",
  "LABELS_GENERATED",
  "UNLOADED",
  "LOADING_IN_PROGRESS",
  "LOADED",
] as const;
const CONTAINER_REVIEW_FILTERS = [
  "MISSING_REPORT",
  "MISSING_LABELS",
] as const;

export function nextContainerIndexSort(
  current: Pick<ContainerIndexFilters, "direction" | "sort">,
  field: ContainerIndexSortField,
): Pick<ContainerIndexFilters, "direction" | "sort"> {
  if (current.sort !== field) {
    return { direction: DEFAULT_DIRECTION_BY_FIELD[field], sort: field };
  }
  return {
    direction: current.direction === "asc" ? "desc" : "asc",
    sort: field,
  };
}

function normalizeSortField(value: string | undefined): ContainerIndexSortField {
  return CONTAINER_INDEX_SORT_FIELDS.includes(value as ContainerIndexSortField)
    ? (value as ContainerIndexSortField)
    : "createdAt";
}

function normalizeSortDirection(
  value: string | undefined,
  fallback: ContainerIndexSortDirection,
): ContainerIndexSortDirection {
  return CONTAINER_INDEX_SORT_DIRECTIONS.includes(
    value as ContainerIndexSortDirection,
  )
    ? (value as ContainerIndexSortDirection)
    : fallback;
}

function firstSearchValue(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * FILE-UPLOAD-03: badge text and tooltip key for a consolidated container.
 * Returns null for a container that is not consolidated. Calculations
 * (pallets, wages, pay classification) never depend on this flag.
 */
export function containerConsolidationBadge(
  isConsolidated: boolean | null | undefined,
  source: string | null | undefined,
): { labelKey: MessageKey; titleKey: MessageKey; sourceKey: MessageKey | null } | null {
  if (!isConsolidated) return null;
  return {
    labelKey: "i18n.containers.consolidated.badge",
    titleKey: "i18n.containers.consolidated.tooltip",
    sourceKey:
      source === "filename"
        ? "i18n.containers.consolidated.source.filename"
        : source === "content"
          ? "i18n.containers.consolidated.source.content"
          : source === "legacy_container_no"
            ? "i18n.containers.consolidated.source.legacyContainerNo"
            : null,
  };
}

export const CONTAINER_CONSOLIDATED_FILTER_OPTIONS: ReadonlyArray<{
  value: "" | ContainerConsolidatedFilter;
  labelKey: MessageKey;
}> = [
  { value: "", labelKey: "i18n.containers.consolidated.filterAll" },
  { value: "true", labelKey: "i18n.containers.consolidated.filterOnly" },
  { value: "false", labelKey: "i18n.containers.consolidated.filterExclude" },
];
