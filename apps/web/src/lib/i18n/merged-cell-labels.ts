import type { MessageKey } from "./catalog";
import type { Translator } from "./translator";

/**
 * FILE-UPLOAD-04: localized text for the merged-cell codes the worker emits.
 * The API returns only the code, the internal field name and the merged rows;
 * this one helper turns them into a sentence for import detail, container
 * detail and the POD composer.
 */
export const MERGED_CELL_VALUE_SHARED = "MERGED_CELL_VALUE_SHARED";
export const MERGED_CELL_VALUE_TOTAL = "MERGED_CELL_VALUE_TOTAL";
export const MERGED_CELL_VALUE_CROSSES_DESTINATION =
  "MERGED_CELL_VALUE_CROSSES_DESTINATION";
export const MERGED_CELL_LIMIT_EXCEEDED = "MERGED_CELL_LIMIT_EXCEEDED";

const ROW_MESSAGE_KEYS: Record<string, MessageKey> = {
  [MERGED_CELL_VALUE_SHARED]: "i18n.mergedCell.shared",
  [MERGED_CELL_VALUE_TOTAL]: "i18n.mergedCell.total",
  [MERGED_CELL_VALUE_CROSSES_DESTINATION]: "i18n.mergedCell.crossesDestination",
};

const FIELD_KEYS: Record<string, MessageKey> = {
  cartons: "i18n.mergedCell.field.cartons",
  totalCartons: "i18n.mergedCell.field.cartons",
  volumeCbm: "i18n.mergedCell.field.volume",
  weight: "i18n.mergedCell.field.weight",
  weightKg: "i18n.mergedCell.field.weight",
};

export interface MergedCellIssue {
  code?: unknown;
  field?: unknown;
  mergedFirstRow?: unknown;
  mergedLastRow?: unknown;
}

export function isMergedCellCode(code: unknown): boolean {
  return (
    typeof code === "string" &&
    (code in ROW_MESSAGE_KEYS || code === MERGED_CELL_LIMIT_EXCEEDED)
  );
}

/** Localized field name; never the internal name such as `weightKg`. */
export function mergedCellFieldLabel(field: unknown, translator: Translator): string {
  const key =
    typeof field === "string" && FIELD_KEYS[field]
      ? FIELD_KEYS[field]
      : "i18n.mergedCell.field.value";
  return translator.t(key);
}

/** The sentence for a merged-cell code, or null for any other code. */
export function mergedCellIssueText(
  issue: MergedCellIssue,
  translator: Translator,
): string | null {
  const code = typeof issue.code === "string" ? issue.code : null;
  if (code === MERGED_CELL_LIMIT_EXCEEDED) {
    return translator.t("i18n.mergedCell.limitExceeded");
  }
  const key = code ? ROW_MESSAGE_KEYS[code] : undefined;
  if (!key) return null;
  const field = mergedCellFieldLabel(issue.field, translator);
  const first = rowNumber(issue.mergedFirstRow);
  const last = rowNumber(issue.mergedLastRow);
  if (first === null || last === null) {
    // The API drops an invalid row number; say what is known, never "row ?".
    return translator.format("i18n.mergedCell.rowsUnknown", { field });
  }
  return translator.format(key, { field, first, last });
}

function rowNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}
