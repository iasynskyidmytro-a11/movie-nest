import { describe, it, expect } from 'vitest';
import {
  SUPPORTED_DECADES,
  isDecade,
  decadeLabel,
  decadeRange,
} from '@/lib/decade';

describe('SUPPORTED_DECADES', () => {
  it('covers 1950s through 2020s in order (1940s excluded — no TMDB data)', () => {
    expect(SUPPORTED_DECADES).toEqual([
      1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020,
    ]);
  });
});

describe('isDecade', () => {
  it('accepts every supported decade', () => {
    for (const d of SUPPORTED_DECADES) {
      expect(isDecade(d)).toBe(true);
    }
  });

  it('rejects non-decade years', () => {
    expect(isDecade(1985)).toBe(false);
    expect(isDecade(2024)).toBe(false);
    expect(isDecade(1900)).toBe(false); // outside supported range
    expect(isDecade(1940)).toBe(false); // explicitly dropped — no TMDB data
    expect(isDecade(2030)).toBe(false); // future, not yet supported
  });

  it('rejects non-numeric inputs', () => {
    expect(isDecade('1980')).toBe(false);
    expect(isDecade(null)).toBe(false);
    expect(isDecade(undefined)).toBe(false);
    expect(isDecade(NaN)).toBe(false);
    expect(isDecade(1980.5)).toBe(false);
  });
});

describe('decadeLabel', () => {
  it('formats decade with "s" suffix', () => {
    expect(decadeLabel(1980)).toBe('1980s');
    expect(decadeLabel(2020)).toBe('2020s');
  });
});

describe('decadeRange', () => {
  it('returns inclusive 10-year range', () => {
    expect(decadeRange(1990)).toEqual({ startYear: 1990, endYear: 1999 });
    expect(decadeRange(2020)).toEqual({ startYear: 2020, endYear: 2029 });
  });
});
