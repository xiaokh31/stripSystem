/**
 * AMZ-POD-04 Warehouse List field rules. One place owns normalization so the
 * manual form, the import preview and the import confirm cannot disagree.
 */

export const FC_ERROR_CODES = {
  codeInvalid: 'FC_CODE_INVALID',
  codeDuplicate: 'FC_CODE_DUPLICATE',
  addressInvalid: 'FC_ADDRESS_INVALID',
  postalCodeInvalid: 'FC_POSTAL_CODE_INVALID',
  notFound: 'FC_NOT_FOUND',
  inUse: 'FC_IN_USE',
  importFileRequired: 'FC_IMPORT_FILE_REQUIRED',
  importFileInvalid: 'FC_IMPORT_FILE_INVALID',
  importMacroRejected: 'FC_IMPORT_MACRO_REJECTED',
  importSheetInvalid: 'FC_IMPORT_SHEET_INVALID',
  importTooManyRows: 'FC_IMPORT_TOO_MANY_ROWS',
  importNotFound: 'FC_IMPORT_NOT_FOUND',
  importStalePreview: 'FC_IMPORT_STALE_PREVIEW',
  importConflict: 'FC_IMPORT_CONFLICT',
  importDuplicateInFile: 'FC_IMPORT_DUPLICATE_IN_FILE',
  importNew: 'FC_IMPORT_NEW',
  importSame: 'FC_IMPORT_SAME',
  workerFailed: 'FC_IMPORT_WORKER_FAILED',
} as const;

export const FC_CODE_PATTERN = /^[A-Z0-9]{2,10}$/;
export const FC_ADDRESS_MAX_LENGTH = 200;

/**
 * Canadian postal code: no D, F, I, O, Q, U anywhere; no W or Z as the first
 * letter. Normalized form is `A1A 1A1`.
 */
const POSTAL_CODE_COMPACT =
  /^([ABCEGHJ-NPRSTVXY][0-9][ABCEGHJ-NPR-TV-Z])([0-9][ABCEGHJ-NPR-TV-Z][0-9])$/;
/** A trailing `A1A 1A1` / `A1A1A1` token, preceded by a separator or nothing. */
const TRAILING_POSTAL_TOKEN =
  /(?:^|[\s,])([A-Za-z][0-9][A-Za-z]) ?([0-9][A-Za-z][0-9])$/;

export function normalizeFcCode(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const code = raw.trim().toUpperCase();
  return FC_CODE_PATTERN.test(code) ? code : null;
}

/** Trims and collapses every whitespace run (including NBSP) to one space. */
export function normalizeFcAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const address = raw.replace(/\s+/gu, ' ').trim();
  return address.length >= 1 && address.length <= FC_ADDRESS_MAX_LENGTH
    ? address
    : null;
}

export function normalizePostalCode(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const compact = raw.replace(/\s+/gu, '').toUpperCase();
  const match = POSTAL_CODE_COMPACT.exec(compact);
  return match ? `${match[1]} ${match[2]}` : null;
}

/**
 * The postal code at the very end of an address, or null. It never guesses:
 * a malformed trailing token (for example `L5R 4JW`) returns null.
 */
export function postalCodeFromAddressEnd(address: string): string | null {
  const normalized = address.replace(/\s+/gu, ' ').trim();
  const match = TRAILING_POSTAL_TOKEN.exec(normalized);
  return match ? normalizePostalCode(`${match[1]}${match[2]}`) : null;
}

/**
 * POD printed address: `CODE, address`. The postal code is appended only when
 * the address does not already end with a postal code.
 */
export function podPrintAddress(fc: {
  code: string;
  address: string;
  postalCode: string;
}): string {
  const base = `${fc.code}, ${fc.address}`;
  return postalCodeFromAddressEnd(fc.address)
    ? base
    : `${base} ${fc.postalCode}`;
}
