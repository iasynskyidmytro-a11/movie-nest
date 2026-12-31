import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    mediaItem: { findMany: vi.fn() },
  },
}));

vi.mock('@/lib/tmdb', () => ({
  multiSearch: vi.fn(),
}));

import { searchWithFallback, searchLocalMedia } from '@/lib/media-search';
import { prisma } from '@/lib/prisma';
import { multiSearch } from '@/lib/tmdb';
import type { TmdbListItem } from '@/types/tmdb';

beforeEach(() => {
  vi.clearAllMocks();
  // The catalogue holds none of the titles that TMDb finds, unless a test says otherwise.
  vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([]);
});

// A row as the catalog query returns it. Its similarity is above
// WORD_SIMILARITY_THRESHOLD (0.7), so the row "passes" the JS post-filter
// unless the test explicitly sets a lower value.
function makeLocalRow(row: {
  tmdbId:      number;
  title:       string;
  mediaType?:  'movie' | 'tv';
  similarity?: number;
}) {
  return {
    mediaType: 'movie', overview: null, releaseDate: null, posterPath: null, tmdbRating: null,
    similarity: 0.85,
    ...row,
  };
}

// A hit of TMDb's multi search: a film unless the test says `media_type: 'tv'`.
function makeTmdbItem(item: {
  id:              number;
  media_type?:     'movie' | 'tv';
  title?:          string;
  name?:           string;
  release_date?:   string;
  first_air_date?: string;
  adult?:          boolean;
}) {
  return { media_type: 'movie', overview: 'overview', poster_path: '/p.jpg', vote_average: 7.5, ...item };
}

describe('searchLocalMedia', () => {
  it('returns [] for empty query without hitting the DB', async () => {
    const result = await searchLocalMedia({ query: '   ' });
    expect(result).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('passes through DB rows mapped to MediaSearchHit shape', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      makeLocalRow({ tmdbId: 603, title: 'The Matrix', similarity: 0.92 }),
    ]);

    const result = await searchLocalMedia({ query: 'matrix' });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id:        'tmdb-movie-603',
      tmdbId:    603,
      mediaType: 'movie',
      title:     'The Matrix',
      similarity: 0.92,
      actors:    '',
    });
  });

  it('post-filters rows below WORD_SIMILARITY_THRESHOLD (0.7)', async () => {
    // The DB returns 4 candidates at the looser default threshold (0.6); the
    // JS filter must drop the two near-misses ("Terminal" and "Terminus" stand-ins)
    // and keep only the two strong matches.
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      makeLocalRow({ tmdbId: 218, title: 'The Terminator',     similarity: 1.0  }),
      makeLocalRow({ tmdbId: 280, title: 'Terminator 2',       similarity: 1.0  }),
      makeLocalRow({ tmdbId: 594, title: 'The Terminal',       similarity: 0.64 }),
      makeLocalRow({ tmdbId: 999, title: 'Terminus',           similarity: 0.55 }),
    ]);

    const result = await searchLocalMedia({ query: 'terminator' });

    expect(result.map((r) => r.tmdbId)).toEqual([218, 280]);
  });
});

describe('searchWithFallback', () => {
  it('empty query → returns empty db response without any calls', async () => {
    const result = await searchWithFallback({ query: '' });
    expect(result).toEqual({ source: 'db', results: [] });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(multiSearch).not.toHaveBeenCalled();
  });

  it('local has 10+ hits → no TMDB call, source=db', async () => {
    const localRows = Array.from({ length: 12 }, (_, i) =>
      makeLocalRow({ tmdbId: 100 + i, title: `Movie ${i}` }),
    );
    vi.mocked(prisma.$queryRaw).mockResolvedValue(localRows);

    const result = await searchWithFallback({ query: 'movie' });

    expect(result.source).toBe('db');
    expect(result.results).toHaveLength(12);
    expect(multiSearch).not.toHaveBeenCalled();
  });

  it('local 0 hits → TMDB called, source=tmdb', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(multiSearch).mockResolvedValue({
      results: [
        makeTmdbItem({ id: 999, title: 'Niche Indie Film' }),
      ],
    });

    const result = await searchWithFallback({ query: 'niche' });

    expect(result.source).toBe('tmdb');
    expect(result.results).toHaveLength(1);
    expect(result.results[0].tmdbId).toBe(999);
  });

  it('local 3 hits + TMDB returns more → source=mixed, dedup applied', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      makeLocalRow({ tmdbId: 603, title: 'The Matrix' }),
      makeLocalRow({ tmdbId: 604, title: 'The Matrix Reloaded' }),
      makeLocalRow({ tmdbId: 605, title: 'The Matrix Revolutions' }),
    ]);
    vi.mocked(multiSearch).mockResolvedValue({
      results: [
        makeTmdbItem({ id: 603, title: 'The Matrix' }),                          // dup
        makeTmdbItem({ id: 604, title: 'The Matrix Reloaded' }),                 // dup
        makeTmdbItem({ id: 605, title: 'The Matrix Revolutions' }),              // dup
        makeTmdbItem({ id: 624860, title: 'The Matrix Resurrections' }),         // NEW
        makeTmdbItem({ id: 62867, name: 'Sarah Connor Chronicles', media_type: 'tv' }), // NEW (different mediaType)
      ],
    });

    const result = await searchWithFallback({ query: 'matrix' });

    expect(result.source).toBe('mixed');
    // 3 local + 2 new from TMDB (3 dups dropped)
    expect(result.results).toHaveLength(5);
    // Local first
    expect(result.results.slice(0, 3).map((r) => r.tmdbId)).toEqual([603, 604, 605]);
    // TMDB new ones after (TMDB-input order preserved: 624860 before 62867)
    expect(result.results.slice(3).map((r) => r.tmdbId)).toEqual([624860, 62867]);
  });

  it('adult titles are left out of what TMDb adds: by the mark of the hit, and by the row of the catalogue also when the hit has no mark or says "no"', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([
      { tmdbId: 1, mediaType: 'movie', adult: true },
      { tmdbId: 2, mediaType: 'movie', adult: false },
      { tmdbId: 4, mediaType: 'movie', adult: true },
      { tmdbId: 5, mediaType: 'movie', adult: false },
    ] as never);
    vi.mocked(multiSearch).mockResolvedValue({
      results: [
        makeTmdbItem({ id: 1, title: 'Hidden here' }),
        makeTmdbItem({ id: 2, title: 'Marked there since', adult: true }),
        makeTmdbItem({ id: 3, title: 'Marked there, not stored', adult: true }),
        makeTmdbItem({ id: 4, title: 'Hidden here still', adult: false }),
        makeTmdbItem({ id: 5, title: 'Shown here' }),
        makeTmdbItem({ id: 1, name: 'A series with the number of the hidden film', media_type: 'tv' }),
      ],
    });

    const result = await searchWithFallback({ query: 'x' });

    expect(result.results.map((r) => r.id)).toEqual(['tmdb-movie-5', 'tmdb-tv-1']);
  });

  it('dedup respects mediaType — same tmdbId different mediaType not collapsed', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      makeLocalRow({ tmdbId: 42, title: 'Movie 42', mediaType: 'movie' }),
    ]);
    vi.mocked(multiSearch).mockResolvedValue({
      results: [
        makeTmdbItem({ id: 42, title: 'Movie 42', media_type: 'movie' }),    // dup → dropped
        makeTmdbItem({ id: 42, name: 'TV 42', media_type: 'tv' }),           // kept
      ],
    });

    const result = await searchWithFallback({ query: 'fortytwo' });

    expect(result.results).toHaveLength(2);
    expect(result.results.find((r) => r.mediaType === 'movie')).toBeDefined();
    expect(result.results.find((r) => r.mediaType === 'tv')).toBeDefined();
  });

  it('TMDB throws → the local hits, marked as incomplete', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      makeLocalRow({ tmdbId: 1, title: 'Local Hit' }),
    ]);
    vi.mocked(multiSearch).mockRejectedValue(new Error('TMDb request failed: 503'));

    const result = await searchWithFallback({ query: 'whatever' });

    expect(result).toMatchObject({ source: 'db', incomplete: true });
    expect(result.results.map((r) => r.tmdbId)).toEqual([1]);
  });

  it('no local hit, and TMDB throws or answers without a list → incomplete, not "nothing found"', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(multiSearch).mockRejectedValueOnce(new Error('TMDb request failed: 503')).mockResolvedValueOnce({}).mockResolvedValueOnce({ results: [] });
    const search = () => searchWithFallback({ query: 'whatever' });

    expect(await search()).toEqual({ source: 'db', results: [], incomplete: true });
    expect(await search()).toEqual({ source: 'db', results: [], incomplete: true });
    expect(await search()).toEqual({ source: 'tmdb', results: [] });
  });

  it('year filter applied to TMDB hits', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(multiSearch).mockResolvedValue({
      results: [
        makeTmdbItem({ id: 1, title: 'Wrong Year', release_date: '2020-01-01' }),
        makeTmdbItem({ id: 2, title: 'Right Year', release_date: '1999-03-31' }),
        makeTmdbItem({ id: 3, name: 'TV Right', media_type: 'tv', first_air_date: '1999-09-01' }),
      ],
    });

    const result = await searchWithFallback({ query: 'something', year: 1999 });

    expect(result.results.map((r) => r.tmdbId)).toEqual([2, 3]);
  });

  it('mediaType filter applied to TMDB hits', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(multiSearch).mockResolvedValue({
      results: [
        makeTmdbItem({ id: 1, title: 'Movie', media_type: 'movie' }),
        makeTmdbItem({ id: 2, name: 'TV', media_type: 'tv' }),
      ],
    });

    const result = await searchWithFallback({ query: 'x', mediaType: 'tv' });

    expect(result.results.map((r) => r.tmdbId)).toEqual([2]);
  });

  it('result list capped at DESIRED_TOTAL (24)', async () => {
    // 9 local (just under SUFFICIENT to force TMDB call)
    const localRows = Array.from({ length: 9 }, (_, i) =>
      makeLocalRow({ tmdbId: i + 1, title: `Local ${i}` }),
    );
    const tmdbItems = Array.from({ length: 30 }, (_, i) =>
      makeTmdbItem({ id: 1000 + i, title: `Tmdb ${i}` }),
    );
    vi.mocked(prisma.$queryRaw).mockResolvedValue(localRows);
    vi.mocked(multiSearch).mockResolvedValue({ results: tmdbItems });

    const result = await searchWithFallback({ query: 'cap' });

    expect(result.results).toHaveLength(24);
    expect(result.source).toBe('mixed');
    // First 9 are local (preserve order)
    expect(result.results.slice(0, 9).map((r) => r.tmdbId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('drops TMDB items with malformed shape (missing id, wrong media_type)', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    const results: unknown[] = [
      { id: 1, media_type: 'movie', title: 'OK' },
      { media_type: 'movie', title: 'no id' },                  // dropped
      { id: 'x', media_type: 'movie', title: 'string id' },     // dropped
      { id: 2, media_type: 'person', name: 'Person' },          // dropped
      null,                                                      // dropped
      { id: 3, media_type: 'tv', name: 'OK TV' },
    ];
    // Not what TMDb documents, which is the point: hence the cast.
    vi.mocked(multiSearch).mockResolvedValue({ results: results as TmdbListItem[] });

    const result = await searchWithFallback({ query: 'x' });

    expect(result.results.map((r) => r.tmdbId)).toEqual([1, 3]);
  });
});
