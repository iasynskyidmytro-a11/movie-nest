import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock('@/lib/tmdb', () => ({
  fetchMovieChanges: vi.fn(),
  fetchTvChanges:    vi.fn(),
}));

import {
  parseIsoDate,
  formatDate,
  parseArgs,
  chunkDateRange,
  fetchAllChangedIds,
  findExistingByTmdbIds,
  intersectWithCatalog,
} from '@/scripts/refresh-from-changes';
import { prisma } from '@/lib/prisma';
import { fetchMovieChanges, fetchTvChanges } from '@/lib/tmdb';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('parseIsoDate', () => {
  it('parses YYYY-MM-DD as midnight UTC', () => {
    const d = parseIsoDate('2026-05-15');
    expect(d.toISOString()).toBe('2026-05-15T00:00:00.000Z');
  });

  it('throws on wrong format', () => {
    expect(() => parseIsoDate('2026/05/15')).toThrow('YYYY-MM-DD');
    expect(() => parseIsoDate('05-15-2026')).toThrow('YYYY-MM-DD');
    expect(() => parseIsoDate('2026-5-15')).toThrow('YYYY-MM-DD');
    expect(() => parseIsoDate('not-a-date')).toThrow('YYYY-MM-DD');
  });

  it('throws on invalid calendar dates', () => {
    expect(() => parseIsoDate('2026-13-01')).toThrow();
  });
});

describe('formatDate', () => {
  it('formats Date as YYYY-MM-DD in UTC', () => {
    const d = new Date('2026-05-15T14:30:00.000Z');
    expect(formatDate(d)).toBe('2026-05-15');
  });
});

describe('parseArgs', () => {
  it('defaults to yesterday → today (UTC) and commit=false (preview mode) when no args', () => {
    const args = parseArgs(['node', 'script']);
    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    const yesterday = new Date(today); yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    expect(formatDate(args.startDate)).toBe(formatDate(yesterday));
    expect(formatDate(args.endDate)).toBe(formatDate(today));
    // Fail-closed: default = preview (no writes). --commit must be explicit.
    expect(args.commit).toBe(false);
    expect(args.verbose).toBe(false);
    expect(args.type).toBeUndefined();
  });

  it('parses --start-date / --end-date / --type / --commit / --verbose', () => {
    const args = parseArgs([
      'node', 'script',
      '--start-date=2026-04-01',
      '--end-date=2026-04-15',
      '--type=movie',
      '--commit',
      '--verbose',
    ]);
    expect(formatDate(args.startDate)).toBe('2026-04-01');
    expect(formatDate(args.endDate)).toBe('2026-04-15');
    expect(args.type).toBe('movie');
    expect(args.commit).toBe(true);
    expect(args.verbose).toBe(true);
  });

  it('rejects legacy --dry-run flag (replaced by inverted --commit default)', () => {
    expect(() => parseArgs(['node', 'script', '--dry-run'])).toThrow('Unknown arg');
  });

  it('rejects invalid --type', () => {
    expect(() => parseArgs(['node', 'script', '--type=people'])).toThrow('movie');
  });

  it('rejects end-date before start-date', () => {
    expect(() => parseArgs([
      'node', 'script',
      '--start-date=2026-05-15',
      '--end-date=2026-05-01',
    ])).toThrow('must be >= --start-date');
  });

  it('rejects unknown args', () => {
    expect(() => parseArgs(['node', 'script', '--bogus'])).toThrow('Unknown arg');
  });
});

describe('chunkDateRange', () => {
  it('returns single chunk for ranges ≤14 days', () => {
    const start = parseIsoDate('2026-05-01');
    const end   = parseIsoDate('2026-05-14');  // exactly 14d inclusive
    const chunks = chunkDateRange(start, end);
    expect(chunks).toHaveLength(1);
    expect(formatDate(chunks[0].start)).toBe('2026-05-01');
    expect(formatDate(chunks[0].end)).toBe('2026-05-14');
  });

  it('splits >14 days into non-overlapping windows', () => {
    const start = parseIsoDate('2026-05-01');
    const end   = parseIsoDate('2026-05-30');  // 30 days
    const chunks = chunkDateRange(start, end);

    expect(chunks).toHaveLength(3);
    // 14d, 14d, 2d. Each next chunk starts the day AFTER the previous ended.
    expect(formatDate(chunks[0].start)).toBe('2026-05-01');
    expect(formatDate(chunks[0].end)).toBe('2026-05-14');
    expect(formatDate(chunks[1].start)).toBe('2026-05-15');  // <-- prev end + 1 day, no overlap
    expect(formatDate(chunks[1].end)).toBe('2026-05-28');
    expect(formatDate(chunks[2].start)).toBe('2026-05-29');
    expect(formatDate(chunks[2].end)).toBe('2026-05-30');
  });

  it('handles single-day window', () => {
    const start = parseIsoDate('2026-05-15');
    const end   = parseIsoDate('2026-05-15');
    const chunks = chunkDateRange(start, end);
    expect(chunks).toHaveLength(1);
    expect(formatDate(chunks[0].start)).toBe('2026-05-15');
    expect(formatDate(chunks[0].end)).toBe('2026-05-15');
  });

  it('produces no day overlap across all chunks (regression for ChatGPT-flagged bug)', () => {
    const start = parseIsoDate('2026-01-01');
    const end   = parseIsoDate('2026-04-01');  // 90 days
    const chunks = chunkDateRange(start, end);

    // Build flattened sorted list of all chunk boundaries; each chunk's
    // start should be > previous chunk's end (strictly greater = no overlap).
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].start.getTime()).toBeGreaterThan(chunks[i - 1].end.getTime());
    }
  });
});

describe('fetchAllChangedIds', () => {
  it('returns IDs from a single page when total_pages = 1', async () => {
    vi.mocked(fetchMovieChanges).mockResolvedValue({
      results:     [{ id: 1 }, { id: 2 }, { id: 3 }],
      total_pages: 1,
    });

    const ids = await fetchAllChangedIds('movie', '2026-05-15', '2026-05-16');

    expect(Array.from(ids).sort()).toEqual([1, 2, 3]);
    expect(fetchMovieChanges).toHaveBeenCalledTimes(1);
    expect(fetchMovieChanges).toHaveBeenCalledWith({
      start_date: '2026-05-15',
      end_date:   '2026-05-16',
      page:       1,
    });
  });

  it('walks all pages when total_pages > 1', async () => {
    vi.mocked(fetchMovieChanges)
      .mockResolvedValueOnce({ results: [{ id: 1 }, { id: 2 }], total_pages: 3 })
      .mockResolvedValueOnce({ results: [{ id: 3 }, { id: 4 }], total_pages: 3 })
      .mockResolvedValueOnce({ results: [{ id: 5 }],            total_pages: 3 });

    const ids = await fetchAllChangedIds('movie', '2026-05-01', '2026-05-14');

    expect(Array.from(ids).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(fetchMovieChanges).toHaveBeenCalledTimes(3);
    // Page numbers 1, 2, 3 in order
    expect(vi.mocked(fetchMovieChanges).mock.calls.map(c => c[0].page)).toEqual([1, 2, 3]);
  });

  it('dedupes IDs that repeat across pages', async () => {
    vi.mocked(fetchMovieChanges)
      .mockResolvedValueOnce({ results: [{ id: 100 }, { id: 200 }], total_pages: 2 })
      .mockResolvedValueOnce({ results: [{ id: 200 }, { id: 300 }], total_pages: 2 });  // 200 repeats

    const ids = await fetchAllChangedIds('movie', '2026-05-01', '2026-05-14');

    expect(ids.size).toBe(3);
    expect(Array.from(ids).sort((a, b) => a - b)).toEqual([100, 200, 300]);
  });

  it('returns empty set when TMDb returns empty results', async () => {
    vi.mocked(fetchMovieChanges).mockResolvedValue({ results: [], total_pages: 1 });

    const ids = await fetchAllChangedIds('movie', '2026-05-15', '2026-05-16');

    expect(ids.size).toBe(0);
  });

  it('uses fetchTvChanges when mediaType is tv', async () => {
    vi.mocked(fetchTvChanges).mockResolvedValue({
      results:     [{ id: 1399 }],
      total_pages: 1,
    });

    await fetchAllChangedIds('tv', '2026-05-15', '2026-05-16');

    expect(fetchTvChanges).toHaveBeenCalledTimes(1);
    expect(fetchMovieChanges).not.toHaveBeenCalled();
  });
});

describe('findExistingByTmdbIds', () => {
  it('returns matched rows from a single batch when ids fit', async () => {
    vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true }).mockResolvedValue([
      { tmdbId: 1, mediaType: 'movie', title: 'A' },
      { tmdbId: 2, mediaType: 'movie', title: 'B' },
    ]);

    const matches = await findExistingByTmdbIds('movie', [1, 2, 3, 4, 5]);

    expect(matches).toHaveLength(2);
    expect(matches[0]).toEqual({ tmdbId: 1, mediaType: 'movie', title: 'A' });
    expect(prisma.mediaItem.findMany).toHaveBeenCalledTimes(1);
    // Verify tuple-safe query: mediaType is a literal string, not an IN list
    const whereArg = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!.where;
    expect(whereArg).toMatchObject({
      mediaType: 'movie',
      tmdbDeletedAt: null,
    });
    expect(whereArg!.tmdbId).toEqual({ in: [1, 2, 3, 4, 5] });
  });

  it('chunks IN-list into multiple queries when ids exceed SQL_IN_CHUNK_SIZE (5000)', async () => {
    // Build 12_000 ids — should trigger 3 chunks (5000 + 5000 + 2000).
    const ids = Array.from({ length: 12_000 }, (_, i) => i + 1);
    vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true }).mockResolvedValue([]);

    await findExistingByTmdbIds('movie', ids);

    expect(prisma.mediaItem.findMany).toHaveBeenCalledTimes(3);
    const chunkSizes = vi.mocked(prisma.mediaItem.findMany).mock.calls.map(
      c => (c[0]!.where!.tmdbId as { in: number[] }).in.length,
    );
    expect(chunkSizes).toEqual([5000, 5000, 2000]);
  });

  it('skips already-deleted rows via WHERE tmdbDeletedAt: null', async () => {
    vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true }).mockResolvedValue([]);
    await findExistingByTmdbIds('movie', [1]);
    const whereArg = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!.where;
    expect(whereArg!.tmdbDeletedAt).toBeNull();
  });
});

describe('intersectWithCatalog', () => {
  it('queries movie and tv separately (tuple-safe — no Cartesian mismatch)', async () => {
    vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true })
      .mockResolvedValueOnce([{ tmdbId: 550, mediaType: 'movie', title: 'Fight Club' }])
      .mockResolvedValueOnce([{ tmdbId: 1399, mediaType: 'tv', title: 'GoT'        }]);

    const matches = await intersectWithCatalog(
      new Set([550]),
      new Set([1399]),
      undefined,
    );

    expect(matches).toHaveLength(2);
    expect(prisma.mediaItem.findMany).toHaveBeenCalledTimes(2);
    // First query: mediaType = 'movie'
    expect(vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!.where).toMatchObject({
      mediaType: 'movie',
    });
    // Second query: mediaType = 'tv'
    expect(vi.mocked(prisma.mediaItem.findMany).mock.calls[1][0]!.where).toMatchObject({
      mediaType: 'tv',
    });
  });

  it('respects --type=movie filter (skips tv query)', async () => {
    vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true }).mockResolvedValue([]);

    await intersectWithCatalog(new Set([1]), new Set([2]), 'movie');

    expect(prisma.mediaItem.findMany).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!.where).toMatchObject({
      mediaType: 'movie',
    });
  });

  it('respects --type=tv filter (skips movie query)', async () => {
    vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true }).mockResolvedValue([]);

    await intersectWithCatalog(new Set([1]), new Set([2]), 'tv');

    expect(prisma.mediaItem.findMany).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!.where).toMatchObject({
      mediaType: 'tv',
    });
  });

  it('returns empty array when input id sets are empty', async () => {
    const matches = await intersectWithCatalog(new Set(), new Set(), undefined);
    expect(matches).toEqual([]);
    expect(prisma.mediaItem.findMany).not.toHaveBeenCalled();
  });

  it('demonstrates tuple safety: movie 550 and tv 550 are matched independently', async () => {
    // Same numeric ID exists in both namespaces — should NOT cross-contaminate.
    vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true })
      .mockResolvedValueOnce([{ tmdbId: 550, mediaType: 'movie', title: 'Movie550' }])
      .mockResolvedValueOnce([{ tmdbId: 550, mediaType: 'tv',    title: 'TV550'    }]);

    const matches = await intersectWithCatalog(
      new Set([550]),
      new Set([550]),
      undefined,
    );

    expect(matches).toHaveLength(2);
    expect(matches.find(m => m.mediaType === 'movie')!.title).toBe('Movie550');
    expect(matches.find(m => m.mediaType === 'tv')!.title).toBe('TV550');
  });
});
