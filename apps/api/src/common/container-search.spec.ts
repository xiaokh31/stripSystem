import {
  FBA_SEARCH_MIN_LENGTH,
  compareContainerNumbers,
  fbaSearchTerm,
  normalizeFbaSearchValue,
  escapeSqlLikePattern,
  normalizeContainerSearchValue,
} from './container-search';

describe('container search helpers', () => {
  it('shares one case-insensitive normalization and literal SQL LIKE escaping contract', () => {
    expect(normalizeContainerSearchValue('  Ab12  ')).toBe('ab12');
    expect(escapeSqlLikePattern(String.raw`a%_\\b`)).toBe(
      String.raw`a\%\_\\\\b`,
    );
  });

  it('compares ASCII/alphanumeric chunks case-insensitively and treats leading zero variants as ties', () => {
    expect(compareContainerNumbers('A2', 'a10')).toBeLessThan(0);
    expect(compareContainerNumbers('AB2', 'ab02')).toBe(0);
    expect(compareContainerNumbers('Z9', 'a10')).toBeGreaterThan(0);
  });
});

describe('FBA search normalization (WEB-OPS-10)', () => {
  it('removes every whitespace and upper-cases the query copied from mail or PDF', () => {
    expect(normalizeFbaSearchValue(' fba19\tqx4 \n zk2m ')).toBe(
      'FBA19QX4ZK2M',
    );
  });

  it('enables FBA matching only from four normalized characters', () => {
    expect(FBA_SEARCH_MIN_LENGTH).toBe(4);
    expect(fbaSearchTerm('a b c')).toBeNull();
    expect(fbaSearchTerm(' ab c d ')).toBe('ABCD');
    expect(fbaSearchTerm('   ')).toBeNull();
  });
});
