import {
  sanitizeShipmentWarnings,
  shipmentLineFields,
  weightKgText,
} from './shipment-line-fields';

describe('shipmentLineFields (AMZ-POD-03)', () => {
  it('maps the AMZ-POD-01 parsed line fields onto the column values', () => {
    expect(
      shipmentLineFields({
        rowNumber: 7,
        fbaShipmentId: ' FBATEST0001 ',
        referenceNo: 'REF-1',
        weightKg: 412.5,
        shipmentWarnings: [
          { code: 'REFERENCE_MISSING', rowNumber: 7, field: 'referenceNo' },
        ],
      }),
    ).toEqual({
      fbaShipmentId: 'FBATEST0001',
      referenceNo: 'REF-1',
      weightKg: '412.500',
      shipmentWarnings: [
        { code: 'REFERENCE_MISSING', rowNumber: 7, field: 'referenceNo' },
      ],
    });
  });

  it('returns nulls and no warnings for parsers without shipment fields', () => {
    expect(
      shipmentLineFields({ rowNumber: 3, destinationCode: 'YEG2' }),
    ).toEqual({
      fbaShipmentId: null,
      referenceNo: null,
      weightKg: null,
      shipmentWarnings: [],
    });
    expect(shipmentLineFields(null).shipmentWarnings).toEqual([]);
  });

  it('never clamps a weight the Decimal(12,3) column cannot hold', () => {
    expect(
      shipmentLineFields({
        rowNumber: 9,
        weightKg: 1e12,
        shipmentWarnings: [],
      }),
    ).toMatchObject({
      weightKg: null,
      shipmentWarnings: [
        { code: 'WEIGHT_INVALID', rowNumber: 9, field: 'weightKg' },
      ],
    });
    expect(shipmentLineFields({ weightKg: Number.NaN }).weightKg).toBeNull();
    expect(shipmentLineFields({ weightKg: '18.25' }).weightKg).toBe('18.250');
    expect(shipmentLineFields({ weightKg: 0 }).weightKg).toBe('0.000');
  });

  it('keeps only code, rowNumber and field in stored warnings', () => {
    expect(
      sanitizeShipmentWarnings([
        { code: 'FBA_MISSING', rowNumber: 4, field: 'fbaShipmentId', raw: 'x' },
        { rowNumber: 5 },
        'FBA_MISSING',
      ]),
    ).toEqual([{ code: 'FBA_MISSING', rowNumber: 4, field: 'fbaShipmentId' }]);
  });

  it('keeps valid merged row numbers and drops only an invalid one (FILE-UPLOAD-04)', () => {
    expect(
      sanitizeShipmentWarnings([
        {
          code: 'MERGED_CELL_VALUE_SHARED',
          rowNumber: 25,
          field: 'weightKg',
          mergedFirstRow: 24,
          mergedLastRow: 26,
        },
        {
          code: 'MERGED_CELL_VALUE_TOTAL',
          rowNumber: 24,
          field: 'weightKg',
          mergedFirstRow: '24',
          mergedLastRow: 26.5,
        },
        {
          code: 'MERGED_CELL_VALUE_SHARED',
          rowNumber: 26,
          field: 'cartons',
          mergedFirstRow: 24,
          mergedLastRow: Number.MAX_SAFE_INTEGER + 1,
        },
      ]),
    ).toEqual([
      {
        code: 'MERGED_CELL_VALUE_SHARED',
        rowNumber: 25,
        field: 'weightKg',
        mergedFirstRow: 24,
        mergedLastRow: 26,
      },
      { code: 'MERGED_CELL_VALUE_TOTAL', rowNumber: 24, field: 'weightKg' },
      {
        code: 'MERGED_CELL_VALUE_SHARED',
        rowNumber: 26,
        field: 'cartons',
        mergedFirstRow: 24,
      },
    ]);
    // Older warnings keep their exact stored shape.
    expect(
      Object.keys(
        sanitizeShipmentWarnings([
          { code: 'WEIGHT_MISSING', rowNumber: 4, field: 'weightKg' },
        ])[0],
      ),
    ).toEqual(['code', 'rowNumber', 'field']);
  });

  it('normalizes stored Decimal values for comparison', () => {
    expect(
      weightKgText({ toFixed: (digits: number) => (1.5).toFixed(digits) }),
    ).toBe('1.500');
    expect(weightKgText(null)).toBeNull();
    expect(weightKgText(2)).toBe('2.000');
  });
});
