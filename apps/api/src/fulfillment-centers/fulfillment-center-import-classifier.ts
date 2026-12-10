import {
  FC_ERROR_CODES,
  normalizeFcAddress,
  normalizeFcCode,
  postalCodeFromAddressEnd,
} from './fulfillment-center-rules';

export interface WarehouseListSourceRow {
  rowNo: number;
  code: string;
  address: string;
}

export type FcImportRowStatus = 'NEW' | 'SAME' | 'CONFLICT' | 'INVALID';

export interface FcImportPreviewRow {
  rowNo: number;
  code: string;
  address: string;
  postalCode: string | null;
  status: FcImportRowStatus;
  resultCode: string;
  existingId: string | null;
}

export interface FcImportCounts {
  rowCount: number;
  newCount: number;
  sameCount: number;
  conflictCount: number;
  invalidCount: number;
}

export interface ExistingFulfillmentCenter {
  id: string;
  code: string;
  address: string;
  postalCode: string;
}

/**
 * Classifies each source row against the current Warehouse List. Import only
 * adds: an existing code is either SAME (skipped) or CONFLICT (never
 * overwritten). Rows whose postal code cannot be read from the end of the
 * address are INVALID with FC_POSTAL_CODE_INVALID; the value is not guessed.
 */
export function classifyWarehouseListRows(
  rows: readonly WarehouseListSourceRow[],
  existing: readonly ExistingFulfillmentCenter[],
): { rows: FcImportPreviewRow[]; counts: FcImportCounts } {
  const byCode = new Map(existing.map((item) => [item.code, item]));
  const seen = new Set<string>();
  const result = rows.map((row): FcImportPreviewRow => {
    const code = normalizeFcCode(row.code);
    const address = normalizeFcAddress(row.address);
    const base = {
      rowNo: row.rowNo,
      code: code ?? row.code.trim(),
      address: address ?? row.address.trim(),
      postalCode: null,
      existingId: null,
    };
    if (!code) {
      return invalid(base, FC_ERROR_CODES.codeInvalid);
    }
    if (!address) {
      return invalid(base, FC_ERROR_CODES.addressInvalid);
    }
    if (seen.has(code)) {
      return invalid(base, FC_ERROR_CODES.importDuplicateInFile);
    }
    seen.add(code);
    const postalCode = postalCodeFromAddressEnd(address);
    if (!postalCode) {
      return invalid(base, FC_ERROR_CODES.postalCodeInvalid);
    }
    const current = byCode.get(code);
    if (!current) {
      return {
        ...base,
        postalCode,
        status: 'NEW',
        resultCode: FC_ERROR_CODES.importNew,
      };
    }
    const same =
      current.address === address && current.postalCode === postalCode;
    return {
      ...base,
      postalCode,
      existingId: current.id,
      status: same ? 'SAME' : 'CONFLICT',
      resultCode: same
        ? FC_ERROR_CODES.importSame
        : FC_ERROR_CODES.importConflict,
    };
  });

  return { rows: result, counts: countRows(result) };
}

export function countRows(rows: readonly FcImportPreviewRow[]): FcImportCounts {
  const count = (status: FcImportRowStatus) =>
    rows.filter((row) => row.status === status).length;
  return {
    rowCount: rows.length,
    newCount: count('NEW'),
    sameCount: count('SAME'),
    conflictCount: count('CONFLICT'),
    invalidCount: count('INVALID'),
  };
}

function invalid(
  base: Omit<FcImportPreviewRow, 'status' | 'resultCode'>,
  resultCode: string,
): FcImportPreviewRow {
  return { ...base, status: 'INVALID', resultCode };
}
