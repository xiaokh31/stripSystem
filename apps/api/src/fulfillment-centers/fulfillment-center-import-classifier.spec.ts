import { classifyWarehouseListRows } from './fulfillment-center-import-classifier';

// Synthetic boundary rows; the real template is counted in the E2E report only.
describe('Warehouse List import classification', () => {
  const existing = [
    {
      id: 'fc-same',
      code: 'TSTA',
      address: '1 Same Way, Testville, AB T0T 0T0',
      postalCode: 'T0T 0T0',
    },
    {
      id: 'fc-conflict',
      code: 'TSTB',
      address: '2 Old Way, Testville, AB T1T 1T1',
      postalCode: 'T1T 1T1',
    },
  ];

  it('classifies new, same, conflict and invalid rows with stable codes', () => {
    const { rows, counts } = classifyWarehouseListRows(
      [
        { rowNo: 2, code: 'tstn', address: '9 New Way, Testville, AB T2T 2T2' },
        {
          rowNo: 3,
          code: 'TSTA',
          address: '1 Same  Way, Testville, AB T0T 0T0',
        },
        { rowNo: 4, code: 'TSTB', address: '2 New Way, Testville, AB T1T 1T1' },
        { rowNo: 5, code: 'TSTP', address: '5 Bad Postal Rd, ON L5R 4JW' },
        { rowNo: 6, code: 'TSTQ', address: '6 No Postal Rd, Testville, AB' },
        { rowNo: 7, code: 'X', address: '7 Short Code Rd, AB T3T 3T3' },
        { rowNo: 8, code: 'TSTN', address: '8 Duplicate Rd, AB T4T 4T4' },
        { rowNo: 9, code: 'TSTE', address: '' },
      ],
      existing,
    );

    expect(rows.map((row) => [row.rowNo, row.status, row.resultCode])).toEqual([
      [2, 'NEW', 'FC_IMPORT_NEW'],
      [3, 'SAME', 'FC_IMPORT_SAME'],
      [4, 'CONFLICT', 'FC_IMPORT_CONFLICT'],
      [5, 'INVALID', 'FC_POSTAL_CODE_INVALID'],
      [6, 'INVALID', 'FC_POSTAL_CODE_INVALID'],
      [7, 'INVALID', 'FC_CODE_INVALID'],
      [8, 'INVALID', 'FC_IMPORT_DUPLICATE_IN_FILE'],
      [9, 'INVALID', 'FC_ADDRESS_INVALID'],
    ]);
    expect(rows[0]).toMatchObject({ code: 'TSTN', postalCode: 'T2T 2T2' });
    expect(rows[2]).toMatchObject({ existingId: 'fc-conflict' });
    expect(counts).toEqual({
      rowCount: 8,
      newCount: 1,
      sameCount: 1,
      conflictCount: 1,
      invalidCount: 5,
    });
  });
});
