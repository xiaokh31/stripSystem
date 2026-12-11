import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SYNTHETIC_INVALID_WORKBOOK_UPLOADS } from '../../test/synthetic-cfb';
import {
  assertWorkbookFileFormat,
  importFilenameExtension,
  WorkbookFileFormatError,
} from './workbook-file-format';

const samples = resolve(__dirname, '..', '..', '..', '..', 'samples');
// Real customer .xls (BIFF8) and a real .xlsx; only format facts are asserted.
const realXls = resolve(samples, 'unloading-plans', 'ECMU6316061B.xls');
const realXlsx = resolve(
  samples,
  'unloading-plans',
  'CAAU8011090 UNLOADING PLAN.xlsx',
);
// LibreOffice conversion of a real .xlsx (see worker tests/fixtures/xls_equivalence).
const convertedXls = resolve(
  samples,
  'xls-equivalence',
  'CAAU8011090 UNLOADING PLAN.xls',
);

function rejection(buffer: Buffer, filename: string): string {
  try {
    assertWorkbookFileFormat(buffer, filename);
  } catch (error) {
    if (error instanceof WorkbookFileFormatError) return error.code;
    throw error;
  }
  return 'ACCEPTED';
}

describe('assertWorkbookFileFormat (FILE-UPLOAD-02)', () => {
  it('accepts real .xlsx and real BIFF8 .xls bytes under their own extension', () => {
    expect(assertWorkbookFileFormat(readFileSync(realXlsx), 'plan.xlsx')).toBe(
      'XLSX',
    );
    expect(assertWorkbookFileFormat(readFileSync(realXls), 'plan.xls')).toBe(
      'XLS',
    );
    expect(
      assertWorkbookFileFormat(readFileSync(convertedXls), 'PLAN.XLS'),
    ).toBe('XLS');
  });

  it('rejects real bytes under the other extension instead of renaming them', () => {
    expect(rejection(readFileSync(realXls), 'plan.xlsx')).toBe(
      'IMPORT_FILE_CONTENT_MISMATCH',
    );
    expect(rejection(readFileSync(realXlsx), 'plan.xls')).toBe(
      'IMPORT_FILE_CONTENT_MISMATCH',
    );
  });

  it.each(SYNTHETIC_INVALID_WORKBOOK_UPLOADS)(
    'rejects SYNTHETIC $name with $code',
    ({ bytes, filename, code }) => {
      expect(rejection(bytes(), filename)).toBe(code);
    },
  );

  it('keeps refusing types other than .xlsx and .xls', () => {
    for (const filename of ['plan.xlsm', 'plan.xlsb', 'plan.csv', 'plan']) {
      expect(rejection(readFileSync(realXlsx), filename)).toBe(
        'INVALID_IMPORT_FILE_TYPE',
      );
    }
  });

  it('projects the stored extension, defaulting legacy rows to .xlsx', () => {
    expect(importFilenameExtension('卸柜.XLS')).toBe('.xls');
    expect(importFilenameExtension('plan.xlsx')).toBe('.xlsx');
    expect(importFilenameExtension('')).toBe('.xlsx');
  });
});
