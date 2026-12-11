/**
 * SYNTHETIC compound-file (OLE2) builders for FILE-UPLOAD-02 negative tests.
 *
 * These bytes are constructed, never customer files. They exercise only the
 * fail-closed boundary: encrypted (FILEPASS), macro (VBA storage / Excel 4.0
 * macro sheet) and content-mismatch checks. Port of the builder in
 * apps/worker-python/tests/unit/test_xls_source.py.
 */

const SECTOR = 512;
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

export function syntheticCompoundFile(streams: Record<string, Buffer>): Buffer {
  const entries = Object.entries(streams).map(([name, data]) => {
    let padded = Buffer.concat([
      data,
      Buffer.alloc(Math.max(0, 4096 - data.length)),
    ]);
    padded = Buffer.concat([
      padded,
      Buffer.alloc((SECTOR - (padded.length % SECTOR)) % SECTOR),
    ]);
    return { name, data: padded };
  });

  const streamSectors: Array<{ start: number; count: number }> = [];
  let nextSector = 0;
  for (const entry of entries) {
    const count = entry.data.length / SECTOR;
    streamSectors.push({ start: nextSector, count });
    nextSector += count;
  }
  const dirSectors = Math.ceil(((1 + entries.length) * 128) / SECTOR);
  const dirStart = nextSector;
  const fatStart = dirStart + dirSectors;
  let fatSectors = 1;
  while (fatStart + fatSectors > fatSectors * (SECTOR / 4)) fatSectors += 1;

  const fat: number[] = [];
  for (const { start, count } of streamSectors) {
    for (let offset = 0; offset < count; offset += 1) {
      fat.push(offset < count - 1 ? start + offset + 1 : 0xfffffffe);
    }
  }
  for (let offset = 0; offset < dirSectors; offset += 1) {
    fat.push(offset < dirSectors - 1 ? dirStart + offset + 1 : 0xfffffffe);
  }
  for (let index = 0; index < fatSectors; index += 1) fat.push(0xfffffffd);
  while (fat.length < fatSectors * (SECTOR / 4)) fat.push(0xffffffff);

  const dirEntry = (
    name: string,
    kind: number,
    start: number,
    size: number,
    child: number,
    right: number,
  ): Buffer => {
    const entry = Buffer.alloc(128);
    const encoded = Buffer.from(`${name}\u0000`, 'utf16le');
    encoded.copy(entry, 0);
    entry.writeUInt16LE(encoded.length, 64);
    entry[66] = kind;
    entry[67] = 1;
    entry.writeInt32LE(-1, 68);
    entry.writeInt32LE(right, 72);
    entry.writeInt32LE(child, 76);
    entry.writeInt32LE(start, 116);
    entry.writeUInt32LE(size, 120);
    return entry;
  };

  const directoryParts = [
    dirEntry('Root Entry', 5, -2, 0, entries.length ? 1 : -1, -1),
    ...entries.map((entry, index) =>
      dirEntry(
        entry.name,
        2,
        streamSectors[index].start,
        entry.data.length,
        -1,
        index + 1 < entries.length ? index + 2 : -1,
      ),
    ),
  ];
  let directory = Buffer.concat(directoryParts);
  directory = Buffer.concat([
    directory,
    Buffer.alloc(dirSectors * SECTOR - directory.length),
  ]);

  const header = Buffer.alloc(512);
  CFB_MAGIC.copy(header, 0);
  header.writeUInt16LE(0x3e, 24);
  header.writeUInt16LE(3, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(fatSectors, 44);
  header.writeInt32LE(dirStart, 48);
  header.writeUInt32LE(4096, 56);
  header.writeInt32LE(-2, 60);
  header.writeInt32LE(-2, 68);
  for (let index = 0; index < 109; index += 1) {
    header.writeUInt32LE(
      index < fatSectors ? fatStart + index : 0xffffffff,
      76 + index * 4,
    );
  }

  const fatBytes = Buffer.alloc(fat.length * 4);
  fat.forEach((value, index) => fatBytes.writeUInt32LE(value, index * 4));
  return Buffer.concat([
    header,
    ...entries.map((entry) => entry.data),
    directory,
    fatBytes,
  ]);
}

function biffRecord(type: number, payload = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt16LE(type, 0);
  head.writeUInt16LE(payload.length, 2);
  return Buffer.concat([head, payload]);
}

/** A BIFF8 workbook-globals substream with one BOUNDSHEET. */
export function syntheticWorkbookGlobals(
  options: { encrypted?: boolean; macroSheet?: boolean } = {},
): Buffer {
  const bof = Buffer.alloc(16);
  bof.writeUInt16LE(0x0600, 0);
  bof.writeUInt16LE(0x0005, 2);
  const boundsheet = Buffer.alloc(9);
  boundsheet[5] = options.macroSheet ? 0x01 : 0x00;
  boundsheet[6] = 1;
  boundsheet[8] = 0x41;
  return Buffer.concat([
    biffRecord(0x0809, bof),
    ...(options.encrypted
      ? [
          biffRecord(
            0x002f,
            Buffer.concat([Buffer.from([1, 0]), Buffer.alloc(52)]),
          ),
        ]
      : []),
    biffRecord(0x0085, boundsheet),
    biffRecord(0x000a),
  ]);
}

export const SYNTHETIC_INVALID_WORKBOOK_UPLOADS: Array<{
  name: string;
  filename: string;
  bytes: () => Buffer;
  code: string;
}> = [
  {
    name: 'zip bytes named .xls',
    filename: 'synthetic-zip-named.xls',
    bytes: () => Buffer.from('PK\u0003\u0004synthetic-zip-body', 'latin1'),
    code: 'IMPORT_FILE_CONTENT_MISMATCH',
  },
  {
    name: 'compound file named .xlsx',
    filename: 'synthetic-cfb-named.xlsx',
    bytes: () =>
      syntheticCompoundFile({ Workbook: syntheticWorkbookGlobals() }),
    code: 'IMPORT_FILE_CONTENT_MISMATCH',
  },
  {
    name: 'HTML disguised as .xls',
    filename: 'synthetic-html.xls',
    bytes: () =>
      Buffer.from(
        '<html><body><table><tr><td>1</td></tr></table></body></html>',
      ),
    code: 'IMPORT_FILE_CONTENT_MISMATCH',
  },
  {
    name: 'SpreadsheetML XML disguised as .xls',
    filename: 'synthetic-xml.xls',
    bytes: () =>
      Buffer.from(
        '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"/>',
      ),
    code: 'IMPORT_FILE_CONTENT_MISMATCH',
  },
  {
    name: 'encrypted .xls (FILEPASS)',
    filename: 'synthetic-encrypted.xls',
    bytes: () =>
      syntheticCompoundFile({
        Workbook: syntheticWorkbookGlobals({ encrypted: true }),
      }),
    code: 'IMPORT_FILE_ENCRYPTED',
  },
  {
    name: 'encrypted OOXML package named .xlsx',
    filename: 'synthetic-encrypted.xlsx',
    bytes: () =>
      syntheticCompoundFile({
        EncryptionInfo: Buffer.from('synthetic'),
        EncryptedPackage: Buffer.from('synthetic'),
      }),
    code: 'IMPORT_FILE_ENCRYPTED',
  },
  {
    name: '.xls with a VBA project',
    filename: 'synthetic-vba.xls',
    bytes: () =>
      syntheticCompoundFile({
        Workbook: syntheticWorkbookGlobals(),
        _VBA_PROJECT_CUR: Buffer.from('synthetic'),
      }),
    code: 'IMPORT_FILE_MACRO_NOT_ALLOWED',
  },
  {
    name: '.xls with an Excel 4.0 macro sheet',
    filename: 'synthetic-xl4.xls',
    bytes: () =>
      syntheticCompoundFile({
        Workbook: syntheticWorkbookGlobals({ macroSheet: true }),
      }),
    code: 'IMPORT_FILE_MACRO_NOT_ALLOWED',
  },
  {
    name: 'empty .xls',
    filename: 'synthetic-empty.xls',
    bytes: () => Buffer.alloc(0),
    code: 'EMPTY_IMPORT_FILE',
  },
];
