import {
  normalizeFcAddress,
  normalizeFcCode,
  normalizePostalCode,
  podPrintAddress,
  postalCodeFromAddressEnd,
} from './fulfillment-center-rules';

// Synthetic values only (codes TST*, invented addresses).
describe('Fulfillment Center field rules', () => {
  it('trims and upper-cases codes and enforces 2-10 letters or digits', () => {
    expect(normalizeFcCode(' tst1 ')).toBe('TST1');
    expect(normalizeFcCode('AB')).toBe('AB');
    expect(normalizeFcCode('ABCDEFGHIJ')).toBe('ABCDEFGHIJ');
    expect(normalizeFcCode('A')).toBeNull();
    expect(normalizeFcCode('ABCDEFGHIJK')).toBeNull();
    expect(normalizeFcCode('TS-1')).toBeNull();
    expect(normalizeFcCode('TS 1')).toBeNull();
    expect(normalizeFcCode('')).toBeNull();
    expect(normalizeFcCode(42)).toBeNull();
  });

  it('collapses whitespace (including NBSP) and bounds the address to 1-200 characters', () => {
    expect(normalizeFcAddress('  1 Test  Way, AB  ')).toBe('1 Test Way, AB');
    expect(normalizeFcAddress('x'.repeat(200))).toHaveLength(200);
    expect(normalizeFcAddress('x'.repeat(201))).toBeNull();
    expect(normalizeFcAddress('   ')).toBeNull();
  });

  it('normalizes Canadian postal codes to A1A 1A1 and rejects invalid letters', () => {
    expect(normalizePostalCode('t0t0t0')).toBe('T0T 0T0');
    expect(normalizePostalCode(' T0T  0T0 ')).toBe('T0T 0T0');
    expect(normalizePostalCode('T0T 0TW')).toBeNull();
    expect(normalizePostalCode('D0T 0T0')).toBeNull();
    expect(normalizePostalCode('W0T 0T0')).toBeNull();
    expect(normalizePostalCode('T0T 0O0')).toBeNull();
    expect(normalizePostalCode('12345')).toBeNull();
  });

  it('reads the postal code only from the very end of the address and never guesses', () => {
    expect(postalCodeFromAddressEnd('1 Test Way, Testville, AB T0T 0T0')).toBe(
      'T0T 0T0',
    );
    expect(postalCodeFromAddressEnd('1 Test Way, AB T0T 0T0')).toBe('T0T 0T0');
    expect(postalCodeFromAddressEnd('1 Test Way, AB T0T0T0')).toBe('T0T 0T0');
    expect(postalCodeFromAddressEnd('1 Test Way, Testville, AB')).toBeNull();
    expect(postalCodeFromAddressEnd('1 Test Way, AB T0T 0TW')).toBeNull();
    expect(postalCodeFromAddressEnd('T0T 0T0 Test Way, AB')).toBeNull();
    expect(postalCodeFromAddressEnd('1 Test WayT0T 0T0')).toBeNull();
  });

  it('prints CODE, address and appends the postal code only when missing', () => {
    expect(
      podPrintAddress({
        code: 'TST1',
        address: '1 Test Way, Testville, AB T0T 0T0',
        postalCode: 'T0T 0T0',
      }),
    ).toBe('TST1, 1 Test Way, Testville, AB T0T 0T0');
    expect(
      podPrintAddress({
        code: 'TST2',
        address: '2 Test Way, Testville, AB',
        postalCode: 'T1T 1T1',
      }),
    ).toBe('TST2, 2 Test Way, Testville, AB T1T 1T1');
  });
});
