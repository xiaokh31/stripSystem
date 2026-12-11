/**
 * FILE-UPLOAD-03: consolidated-container marker from a worker parse result.
 *
 * The worker applies the business rule (a `B` after the 11-character number in
 * the original file name or the sheet) and reports `consolidated` plus
 * `consolidatedSource`. The API only persists it; it never derives the flag
 * from the container number itself.
 */
export const CONSOLIDATED_SOURCES = [
  'filename',
  'content',
  'legacy_container_no',
] as const;
export type ConsolidatedSource = (typeof CONSOLIDATED_SOURCES)[number];

export interface ContainerConsolidationFields {
  isConsolidated: boolean;
  consolidatedSource: ConsolidatedSource | null;
}

export function consolidatedFieldsFromParse(
  parsedResult: unknown,
): ContainerConsolidationFields {
  if (!parsedResult || typeof parsedResult !== 'object') {
    return { isConsolidated: false, consolidatedSource: null };
  }
  const record = parsedResult as Record<string, unknown>;
  if (record.consolidated !== true) {
    return { isConsolidated: false, consolidatedSource: null };
  }
  const source = record.consolidatedSource;
  return {
    isConsolidated: true,
    consolidatedSource:
      source === 'filename' || source === 'content' ? source : null,
  };
}
