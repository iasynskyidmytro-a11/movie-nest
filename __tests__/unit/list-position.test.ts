import { describe, it, expect } from 'vitest';
import {
  LIST_START,
  neighbourOf,
  orderByRating,
  positionOnPage,
  resolvePosition,
  rowsThatFit,
} from '@/lib/list-position';

const list = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}` }));

describe('orderByRating', () => {
  // 7.112 and 7.148 are both listed as 7.1.
  const items = [
    { id: 'a', tmdbRating: 7.112 },
    { id: 'b', tmdbRating: 9 },
    { id: 'c', tmdbRating: 7.148 },
    { id: 'd', tmdbRating: 10 },
  ];

  it('compares ratings as numbers, high first', () => {
    expect(orderByRating(items, false).map((i) => i.id)).toEqual(['d', 'b', 'a', 'c']);
  });

  it('keeps the given order of titles that show the same rating, low first as well', () => {
    expect(orderByRating([...items].reverse(), true).map((i) => i.id)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('counts a title without a rating as 0', () => {
    const unrated = [{ id: 'none', tmdbRating: null }, { id: 'low', tmdbRating: 0.4 }, { id: 'zero', tmdbRating: 0 }];
    expect(orderByRating(unrated, false).map((i) => i.id)).toEqual(['low', 'none', 'zero']);
    expect(orderByRating(unrated, true).map((i) => i.id)).toEqual(['none', 'zero', 'low']);
  });

  it('does not change the list it is given', () => {
    orderByRating(items, false);
    expect(items.map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('resolvePosition', () => {
  it('computes the page from the row', () => {
    expect(resolvePosition(list(200), { index: 23, id: null }, 24)).toEqual({ index: 23, page: 1, totalPages: 9 });
    expect(resolvePosition(list(200), { index: 24, id: null }, 24)).toEqual({ index: 24, page: 2, totalPages: 9 });
  });

  it('follows the title, whatever the remembered row says', () => {
    expect(resolvePosition(list(200), { index: 0, id: 't100' }, 24)).toEqual({ index: 100, page: 5, totalPages: 9 });
  });

  it('stays at the remembered row when the title is not in the list', () => {
    expect(resolvePosition(list(200), { index: 50, id: 'gone' }, 24).page).toBe(3);
  });

  it('turns a row past the end into the last one', () => {
    expect(resolvePosition(list(48), { index: 192, id: null }, 24)).toEqual({ index: 47, page: 2, totalPages: 2 });
  });

  it('turns a negative row into the first one', () => {
    expect(resolvePosition(list(48), { index: -24, id: null }, 24).index).toBe(0);
  });

  it('is page 1 of 0 for an empty list', () => {
    expect(resolvePosition([], { index: 50, id: 't50' }, 24)).toEqual({ index: 0, page: 1, totalPages: 0 });
  });

  it('keeps the title on the page when the page size changes', () => {
    const position = { index: 118, id: 't118' };
    expect([24, 33, 19, 24].map((size) => resolvePosition(list(200), position, size).page)).toEqual([5, 4, 7, 5]);
  });

  it('starts at the first row', () => {
    expect(resolvePosition(list(200), LIST_START, 24).page).toBe(1);
  });
});

describe('rowsThatFit', () => {
  it('counts whole rows, with a gap between them but not after the last', () => {
    // 24 rows of 33 and 23 gaps of 4.
    expect(rowsThatFit(884, 33, 4)).toBe(24);
    expect(rowsThatFit(883, 33, 4)).toBe(23);
    expect(rowsThatFit(920, 33, 4)).toBe(24);
    expect(rowsThatFit(921, 33, 4)).toBe(25);
  });

  it('is not put off by the rounding of layout', () => {
    expect(rowsThatFit(883.953, 33, 4)).toBe(24);
    expect(rowsThatFit(21 * 36 + 20 * 4.5 - 0.02, 36, 4.5)).toBe(21);
  });

  it('is at least one, however low the window', () => {
    expect(rowsThatFit(20, 33, 4)).toBe(1);
    expect(rowsThatFit(0, 33, 4)).toBe(1);
  });

  it('has no upper limit', () => {
    expect(rowsThatFit(7400, 33, 4)).toBe(200);
  });
});

describe('neighbourOf', () => {
  const before = list(6);
  const without = (...ids: string[]) => before.filter((i) => !ids.includes(i.id));

  it('is the next title, by the old order', () => {
    expect(neighbourOf('t2', before, without('t2'), 2)).toBe('t3');
  });

  it('skips the titles that left together with it, above and below', () => {
    expect(neighbourOf('t2', before, without('t0', 't2', 't3'), 2)).toBe('t4');
  });

  it('is the previous title when no next one is left', () => {
    expect(neighbourOf('t4', before, without('t3', 't4', 't5'), 4)).toBe('t2');
  });

  it('is the row the list stands at for a title that was not listed', () => {
    expect(neighbourOf('hidden', before, before, 3)).toBe('t3');
    expect(neighbourOf('hidden', before, before, 99)).toBe('t5');
  });

  it('is null when nothing is listed', () => {
    expect(neighbourOf('t2', before, [], 2)).toBeNull();
  });
});

describe('positionOnPage', () => {
  it('is the first row of the page', () => {
    expect(positionOnPage(list(200), 3, 24, 't0')).toEqual({ index: 48, id: null });
  });

  it('follows the open title when the page holds it', () => {
    expect(positionOnPage(list(200), 3, 24, 't71')).toEqual({ index: 48, id: 't71' });
    expect(positionOnPage(list(200), 3, 24, 't72')).toEqual({ index: 48, id: null });
  });

  it('follows nothing when no title is open', () => {
    expect(positionOnPage(list(200), 1, 24, null)).toEqual(LIST_START);
  });
});
