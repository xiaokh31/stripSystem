/**
 * AMZ-POD-03: maps the parsed-line shipment fields of the AMZ-POD-01 contract
 * (docs/architecture/11-parsed-line-shipment-fields.md) onto the nullable
 * `ContainerLine` columns. Every import path (built-in parser, parser profile
 * auto-commit and reviewed/corrected profile results) and the historical
 * backfill use this one mapping, so the columns always mean the same thing.
 */

export interface ShipmentWarning {
  code: string;
  rowNumber: number | null;
  field: string | null;
  /**
   * FILE-UPLOAD-04: first and last sheet row of the merged cell a
   * `MERGED_CELL_VALUE_SHARED` / `MERGED_CELL_VALUE_TOTAL` warning refers to.
   * Present only when the worker sent a safe integer.
   */
  mergedFirstRow?: number;
  mergedLastRow?: number;
}

const MERGED_ROW_KEYS = ['mergedFirstRow', 'mergedLastRow'] as const;

export interface ShipmentLineFields {
  fbaShipmentId: string | null;
  referenceNo: string | null;
  /** Decimal(12,3) as a fixed 3-decimal string, or null. */
  weightKg: string | null;
  shipmentWarnings: ShipmentWarning[];
}

// Decimal(12,3) holds at most 9 integer digits.
const WEIGHT_KG_LIMIT = 1_000_000_000;

export function shipmentLineFields(line: unknown): ShipmentLineFields {
  const source = isRecord(line) ? line : {};
  const rowNumber = safeInteger(source.rowNumber);
  const shipmentWarnings = sanitizeShipmentWarnings(source.shipmentWarnings);
  const weight = weightKgValue(source.weightKg);
  if (weight.outOfRange) {
    // Never clamp or guess a weight the column cannot hold.
    shipmentWarnings.push({
      code: 'WEIGHT_INVALID',
      rowNumber,
      field: 'weightKg',
    });
  }
  return {
    fbaShipmentId: trimmedString(source.fbaShipmentId),
    referenceNo: trimmedString(source.referenceNo),
    weightKg: weight.value,
    shipmentWarnings,
  };
}

export function sanitizeShipmentWarnings(value: unknown): ShipmentWarning[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item)) return [];
    const code = trimmedString(item.code);
    if (!code) return [];
    const warning: ShipmentWarning = {
      code,
      rowNumber: safeInteger(item.rowNumber),
      field: trimmedString(item.field),
    };
    // An invalid merged row number drops that field only, never the warning.
    for (const key of MERGED_ROW_KEYS) {
      const row = safeInteger(item[key]);
      if (row !== null) warning[key] = row;
    }
    return [warning];
  });
}

/** Normalizes a stored or parsed weight to the column's 3-decimal text. */
export function weightKgText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object' && 'toFixed' in value) {
    return (value as { toFixed(digits: number): string }).toFixed(3);
  }
  return weightKgValue(value).value;
}

function weightKgValue(value: unknown): {
  value: string | null;
  outOfRange: boolean;
} {
  let numeric: number | null = null;
  if (typeof value === 'number') {
    numeric = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    numeric = Number(value.trim());
  }
  if (numeric === null) return { value: null, outOfRange: false };
  if (!Number.isFinite(numeric) || Math.abs(numeric) >= WEIGHT_KG_LIMIT) {
    return { value: null, outOfRange: true };
  }
  const fixed = numeric.toFixed(3);
  return { value: fixed === '-0.000' ? '0.000' : fixed, outOfRange: false };
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function safeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
