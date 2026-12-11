import { consolidatedFieldsFromParse } from './container-consolidation';

describe('consolidatedFieldsFromParse (FILE-UPLOAD-03)', () => {
  it('persists the worker flag and its source', () => {
    expect(
      consolidatedFieldsFromParse({
        containerNo: 'TEST1234567',
        consolidated: true,
        consolidatedSource: 'filename',
      }),
    ).toEqual({ isConsolidated: true, consolidatedSource: 'filename' });
  });

  it('never derives the flag from the container number', () => {
    expect(
      consolidatedFieldsFromParse({ containerNo: 'TEST1234567B' }),
    ).toEqual({ isConsolidated: false, consolidatedSource: null });
  });

  it('treats a missing, false or unknown-source result safely', () => {
    expect(consolidatedFieldsFromParse(null)).toEqual({
      isConsolidated: false,
      consolidatedSource: null,
    });
    expect(consolidatedFieldsFromParse({ consolidated: false })).toEqual({
      isConsolidated: false,
      consolidatedSource: null,
    });
    expect(
      consolidatedFieldsFromParse({
        consolidated: true,
        consolidatedSource: 'x',
      }),
    ).toEqual({ isConsolidated: true, consolidatedSource: null });
  });
});
