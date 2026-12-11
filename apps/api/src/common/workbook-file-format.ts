/**
 * FILE-UPLOAD-02: decide an unloading-list upload's format from its bytes.
 *
 * Accepted: `.xlsx` (OOXML zip) and `.xls` (BIFF8 inside an OLE2 compound
 * file). The extension must agree with the content; nothing is renamed or
 * coerced. The checks mirror `worker_python/parser/workbook_source.py`, which
 * repeats them before parsing (defence in depth).
 */
import { extname } from 'node:path';

export type WorkbookFileFormat = 'XLSX' | 'XLS';

export const WORKBOOK_FILE_CODES = {
  unsupportedType: 'INVALID_IMPORT_FILE_TYPE',
  empty: 'EMPTY_IMPORT_FILE',
  contentMismatch: 'IMPORT_FILE_CONTENT_MISMATCH',
  encrypted: 'IMPORT_FILE_ENCRYPTED',
  macro: 'IMPORT_FILE_MACRO_NOT_ALLOWED',
} as const;

export type WorkbookFileCode =
  (typeof WORKBOOK_FILE_CODES)[keyof typeof WORKBOOK_FILE_CODES];

export const WORKBOOK_FILE_EXTENSIONS: Record<WorkbookFileFormat, string> = {
  XLSX: '.xlsx',
  XLS: '.xls',
};

export const WORKBOOK_FILE_CONTENT_TYPES: Record<WorkbookFileFormat, string> = {
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  XLS: 'application/vnd.ms-excel',
};

export class WorkbookFileFormatError extends Error {
  constructor(readonly code: WorkbookFileCode) {
    super(code);
  }
}

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ENCRYPTED_OOXML_STREAMS = new Set(['ENCRYPTIONINFO', 'ENCRYPTEDPACKAGE']);
const VBA_STORAGE_NAMES = new Set([
  '_VBA_PROJECT_CUR',
  '_VBA_PROJECT',
  'VBA',
  'MACROS',
]);
const BIFF_BOF = 0x0809;
const BIFF_EOF = 0x000a;
const BIFF_FILEPASS = 0x002f;
const BIFF_BOUNDSHEET = 0x0085;
const BIFF8_VERSION = 0x0600;
// BOUNDSHEET sheet types: 0x01 Excel 4.0 macro sheet, 0x06 VB module.
const BOUNDSHEET_MACRO_TYPES = new Set([0x01, 0x06]);

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECTOR = 0xffffffff;
const NO_STREAM = 0xffffffff;
const MAX_CHAIN_SECTORS = 1 << 20;

/** `.xlsx` or `.xls` from a (canonical) filename; null for anything else. */
export function workbookFormatFromFilename(
  filename: string,
): WorkbookFileFormat | null {
  const extension = extname(filename ?? '').toLocaleLowerCase('en-US');
  if (extension === '.xlsx') return 'XLSX';
  if (extension === '.xls') return 'XLS';
  return null;
}

/** The extension a stored import's filename carries; `.xlsx` for legacy rows. */
export function importFilenameExtension(filename: string): string {
  return WORKBOOK_FILE_EXTENSIONS[
    workbookFormatFromFilename(filename) ?? 'XLSX'
  ];
}

export function assertWorkbookFileFormat(
  buffer: Buffer | undefined,
  canonicalFilename: string,
): WorkbookFileFormat {
  const expected = workbookFormatFromFilename(canonicalFilename);
  if (!expected) {
    throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.unsupportedType);
  }
  if (!buffer || buffer.length === 0) {
    throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.empty);
  }

  if (startsWith(buffer, CFB_MAGIC)) {
    // Classify compound files first: an encrypted .xlsx is a compound file and
    // must report "encrypted", not "mismatch".
    checkCompoundFile(buffer, expected === 'XLS');
    if (expected !== 'XLS') {
      throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.contentMismatch);
    }
    return 'XLS';
  }
  if (startsWith(buffer, ZIP_MAGIC) && expected === 'XLSX') {
    return 'XLSX';
  }
  throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.contentMismatch);
}

function startsWith(buffer: Buffer, magic: Buffer): boolean {
  return (
    buffer.length >= magic.length &&
    buffer.subarray(0, magic.length).equals(magic)
  );
}

interface DirectoryEntry {
  name: string;
  type: number;
  start: number;
  size: number;
}

function checkCompoundFile(buffer: Buffer, expectWorkbook: boolean): void {
  let entries: DirectoryEntry[];
  let readStream: (entry: DirectoryEntry) => Buffer;
  try {
    ({ entries, readStream } = readCompoundFile(buffer));
  } catch {
    throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.contentMismatch);
  }

  const names = new Set(entries.map((entry) => entry.name.toUpperCase()));
  if ([...names].some((name) => ENCRYPTED_OOXML_STREAMS.has(name))) {
    throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.encrypted);
  }
  if ([...names].some((name) => VBA_STORAGE_NAMES.has(name))) {
    throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.macro);
  }
  if (!expectWorkbook) return;

  // "Book" would be BIFF5/7, which is not accepted.
  const workbook = entries.find(
    (entry) => entry.type === 2 && entry.name.toUpperCase() === 'WORKBOOK',
  );
  if (!workbook) {
    throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.contentMismatch);
  }
  let stream: Buffer;
  try {
    stream = readStream(workbook);
  } catch {
    throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.contentMismatch);
  }
  checkWorkbookGlobals(stream);
}

function checkWorkbookGlobals(stream: Buffer): void {
  let offset = 0;
  let first = true;
  while (offset + 4 <= stream.length) {
    const type = stream.readUInt16LE(offset);
    const length = stream.readUInt16LE(offset + 2);
    const payload = stream.subarray(offset + 4, offset + 4 + length);
    offset += 4 + length;
    if (first) {
      first = false;
      if (
        type !== BIFF_BOF ||
        payload.length < 2 ||
        payload.readUInt16LE(0) !== BIFF8_VERSION
      ) {
        throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.contentMismatch);
      }
      continue;
    }
    if (type === BIFF_EOF) return;
    if (type === BIFF_FILEPASS) {
      throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.encrypted);
    }
    if (
      type === BIFF_BOUNDSHEET &&
      payload.length >= 6 &&
      BOUNDSHEET_MACRO_TYPES.has(payload[5])
    ) {
      throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.macro);
    }
  }
  throw new WorkbookFileFormatError(WORKBOOK_FILE_CODES.contentMismatch);
}

/** Minimal read-only OLE2 compound file reader (directory + stream bytes). */
function readCompoundFile(buffer: Buffer): {
  entries: DirectoryEntry[];
  readStream: (entry: DirectoryEntry) => Buffer;
} {
  if (buffer.length < 512) throw new Error('CFB_HEADER');
  const sectorShift = buffer.readUInt16LE(30);
  const miniSectorShift = buffer.readUInt16LE(32);
  if (sectorShift !== 9 && sectorShift !== 12) throw new Error('CFB_SECTOR');
  if (miniSectorShift !== 6) throw new Error('CFB_MINI_SECTOR');
  const sectorSize = 1 << sectorShift;
  const fatSectorCount = buffer.readUInt32LE(44);
  const directoryStart = buffer.readUInt32LE(48);
  const miniCutoff = buffer.readUInt32LE(56);
  const miniFatStart = buffer.readUInt32LE(60);
  let difatSector = buffer.readUInt32LE(68);
  const difatCount = buffer.readUInt32LE(72);

  const sectorOffset = (sector: number): number => {
    const offset = (sector + 1) * sectorSize;
    if (offset >= buffer.length) throw new Error('CFB_SECTOR_RANGE');
    return offset;
  };
  const sectorBytes = (sector: number): Buffer => {
    const offset = sectorOffset(sector);
    return buffer.subarray(
      offset,
      Math.min(offset + sectorSize, buffer.length),
    );
  };

  const fatSectors: number[] = [];
  for (let index = 0; index < 109; index += 1) {
    const sector = buffer.readUInt32LE(76 + index * 4);
    if (sector === FREE_SECTOR || sector === END_OF_CHAIN) continue;
    fatSectors.push(sector);
  }
  for (let step = 0; step < difatCount; step += 1) {
    if (difatSector === END_OF_CHAIN || difatSector === FREE_SECTOR) break;
    const bytes = sectorBytes(difatSector);
    const perSector = sectorSize / 4 - 1;
    for (let index = 0; index < perSector; index += 1) {
      const sector = bytes.readUInt32LE(index * 4);
      if (sector !== FREE_SECTOR && sector !== END_OF_CHAIN) {
        fatSectors.push(sector);
      }
    }
    difatSector = bytes.readUInt32LE(perSector * 4);
  }
  if (fatSectors.length < Math.min(fatSectorCount, 1)) {
    throw new Error('CFB_FAT');
  }
  const fat: number[] = [];
  for (const sector of fatSectors) {
    const bytes = sectorBytes(sector);
    for (let offset = 0; offset + 4 <= bytes.length; offset += 4) {
      fat.push(bytes.readUInt32LE(offset));
    }
  }

  const chain = (start: number, table: number[]): number[] => {
    const sectors: number[] = [];
    const seen = new Set<number>();
    let sector = start;
    while (sector !== END_OF_CHAIN) {
      if (sector >= table.length || seen.has(sector)) {
        throw new Error('CFB_CHAIN');
      }
      if (sectors.length > MAX_CHAIN_SECTORS) throw new Error('CFB_CHAIN_LONG');
      seen.add(sector);
      sectors.push(sector);
      sector = table[sector];
    }
    return sectors;
  };
  const readRegular = (start: number, size: number): Buffer =>
    Buffer.concat(chain(start, fat).map(sectorBytes)).subarray(0, size);

  const directory = Buffer.concat(chain(directoryStart, fat).map(sectorBytes));
  const entries: DirectoryEntry[] = [];
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const type = directory[offset + 66];
    if (type === 0) continue;
    const nameLength = Math.min(directory.readUInt16LE(offset + 64), 64);
    const name = directory
      .subarray(offset, offset + Math.max(nameLength - 2, 0))
      .toString('utf16le');
    entries.push({
      name,
      type,
      start: directory.readUInt32LE(offset + 116),
      size: directory.readUInt32LE(offset + 120),
    });
  }
  const root = entries.find((entry) => entry.type === 5);
  if (!root) throw new Error('CFB_ROOT');

  let miniFat: number[] | null = null;
  let miniStream: Buffer | null = null;
  const readStream = (entry: DirectoryEntry): Buffer => {
    if (entry.start === NO_STREAM || entry.size === 0) return Buffer.alloc(0);
    if (entry.size >= miniCutoff) return readRegular(entry.start, entry.size);
    if (!miniFat || !miniStream) {
      const miniFatBytes =
        miniFatStart === END_OF_CHAIN
          ? Buffer.alloc(0)
          : Buffer.concat(chain(miniFatStart, fat).map(sectorBytes));
      miniFat = [];
      for (let offset = 0; offset + 4 <= miniFatBytes.length; offset += 4) {
        miniFat.push(miniFatBytes.readUInt32LE(offset));
      }
      miniStream = readRegular(root.start, root.size);
    }
    const stream = miniStream;
    const miniSize = 1 << miniSectorShift;
    return Buffer.concat(
      chain(entry.start, miniFat).map((sector) =>
        stream.subarray(sector * miniSize, (sector + 1) * miniSize),
      ),
    ).subarray(0, entry.size);
  };

  return { entries, readStream };
}
