export function normalizeContainerSearchValue(value: string): string {
  return value.trim().toLocaleLowerCase('en-CA');
}

export function escapeSqlLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function compareContainerNumbers(left: string, right: string): number {
  const leftChunks = alphaNumericChunks(normalizeContainerSearchValue(left));
  const rightChunks = alphaNumericChunks(normalizeContainerSearchValue(right));
  const chunkCount = Math.max(leftChunks.length, rightChunks.length);

  for (let index = 0; index < chunkCount; index += 1) {
    const leftChunk = leftChunks[index];
    const rightChunk = rightChunks[index];
    if (leftChunk === undefined) return -1;
    if (rightChunk === undefined) return 1;

    const comparison = compareChunk(leftChunk, rightChunk);
    if (comparison !== 0) return comparison;
  }

  return 0;
}

function alphaNumericChunks(value: string): string[] {
  return value.match(/\d+|\D+/g) ?? [];
}

function compareChunk(left: string, right: string): number {
  const leftIsNumber = /^\d+$/.test(left);
  const rightIsNumber = /^\d+$/.test(right);

  if (leftIsNumber && rightIsNumber) {
    const normalizedLeft = left.replace(/^0+(?=\d)/, '');
    const normalizedRight = right.replace(/^0+(?=\d)/, '');
    if (normalizedLeft.length !== normalizedRight.length) {
      return normalizedLeft.length - normalizedRight.length;
    }
    return asciiCompare(normalizedLeft, normalizedRight);
  }

  return asciiCompare(left, right);
}

function asciiCompare(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * WEB-OPS-10: the container search box also matches
 * `container_lines.fba_shipment_id`. Office users paste FBA numbers from mail
 * or PDF, so every whitespace is removed and the value is upper-cased (the
 * worker stores FBA values upper-cased). Below this many normalized
 * characters only container numbers are matched, so 1-3 characters never scan
 * container lines.
 */
export const FBA_SEARCH_MIN_LENGTH = 4;

/** Stable match-source enum returned by container search endpoints. */
export const CONTAINER_MATCH_SOURCES = [
  'CONTAINER_NO',
  'FBA_SHIPMENT_ID',
] as const;
export type ContainerMatchSource = (typeof CONTAINER_MATCH_SOURCES)[number];

/** At most this many matched FBA values are returned per container. */
export const MATCHED_FBA_SHIPMENT_ID_LIMIT = 3;

export function normalizeFbaSearchValue(value: string): string {
  return value.replace(/\s+/g, '').toLocaleUpperCase('en-CA');
}

/** The normalized FBA term, or null when FBA matching must stay off. */
export function fbaSearchTerm(value: string): string | null {
  const normalized = normalizeFbaSearchValue(value);
  return normalized.length >= FBA_SEARCH_MIN_LENGTH ? normalized : null;
}

export interface ContainerMatchFlags {
  containerNoMatched?: boolean | null;
  fbaMatched?: boolean | null;
  matchedFbaShipmentIds?: string[] | null;
  matchedFbaShipmentCount?: number | string | null;
}

export interface ContainerMatchFields {
  matchedBy: ContainerMatchSource[];
  matchedFbaShipmentIds: string[];
  matchedFbaShipmentCount: number;
}

export function containerMatchFields(
  row: ContainerMatchFlags,
): ContainerMatchFields {
  const matchedBy: ContainerMatchSource[] = [];
  if (row.containerNoMatched) matchedBy.push('CONTAINER_NO');
  if (row.fbaMatched) matchedBy.push('FBA_SHIPMENT_ID');
  return {
    matchedBy,
    matchedFbaShipmentIds: row.fbaMatched
      ? (row.matchedFbaShipmentIds ?? []).slice(
          0,
          MATCHED_FBA_SHIPMENT_ID_LIMIT,
        )
      : [],
    matchedFbaShipmentCount: row.fbaMatched
      ? Number(row.matchedFbaShipmentCount ?? 0)
      : 0,
  };
}
