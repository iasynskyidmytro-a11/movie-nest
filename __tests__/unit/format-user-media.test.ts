import { describe, it, expect } from 'vitest';
import { formatUserMedia, formatUserMediaSlim } from '@/lib/format-user-media';

// Minimal fixture builder. The mappers only read the fields they project,
// so the fixture only needs those — anything else is `undefined` / null.
function buildRow(overrides: {
  inWatchList?:     boolean;
  inWishList?:      boolean;
  createdAt?:       Date;
  bucketEnteredAt?: Date | null;
  posterPathOverride?: string | null;
} = {}) {
  return {
    id:                 'um_test',
    userId:             'user_test',
    mediaItemId:        'mi_test',
    inWatchList:        overrides.inWatchList        ?? true,
    inWishList:         overrides.inWishList         ?? false,
    filePath:           null,
    posterPathOverride: overrides.posterPathOverride ?? null,
    bucketEnteredAt:    overrides.bucketEnteredAt    ?? null,
    createdAt:          overrides.createdAt          ?? new Date('2026-04-01T00:00:00.000Z'),
    updatedAt:          new Date('2026-04-01T00:00:00.000Z'),
    mediaItem: {
      id:               'mi_test',
      tmdbId:           603,
      imdbId:            null,
      mediaType:        'movie',
      title:            'The Matrix',
      originalTitle:     null,
      overview:          null,
      releaseDate:       null,
      posterPath:        null,
      backdropPath:      null,
      tmdbRating:        null,
      tmdbVoteCount:     null,
      runtime:           null,
      genre:             null,
      director:          null,
      writer:            null,
      actors:            null,
      country:           null,
      originalLanguage:  null,
      year:              null,
      tmdbSyncedAt:      null,
      trailerSite:       null,
      trailerKey:        null,
      trailerType:       null,
      trailerName:       null,
      trailerOfficial:   null,
      trailerPublishedAt: null,
      tagline:            null,
      productionCompanies: null,
      budget:             null,
      revenue:            null,
      numberOfSeasons:    null,
      numberOfEpisodes:   null,
      episodeRunTime:     null,
      createdAt:          new Date('2026-04-01T00:00:00.000Z'),
      updatedAt:          new Date('2026-04-01T00:00:00.000Z'),
    },
  } as any;
}

describe('formatUserMediaSlim — bucketEnteredAt', () => {
  it('serializes a non-null bucketEnteredAt to ISO string', () => {
    const ts = new Date('2026-05-05T12:34:56.789Z');
    const out = formatUserMediaSlim(buildRow({ bucketEnteredAt: ts }));

    expect(out.bucketEnteredAt).toBe('2026-05-05T12:34:56.789Z');
  });

  it('falls back to empty string when bucketEnteredAt is null (legacy row)', () => {
    const out = formatUserMediaSlim(buildRow({ bucketEnteredAt: null }));

    expect(out.bucketEnteredAt).toBe('');
  });

  it('always serializes createdAt to ISO regardless of bucketEnteredAt', () => {
    const created = new Date('2026-04-01T08:00:00.000Z');
    const out = formatUserMediaSlim(
      buildRow({ createdAt: created, bucketEnteredAt: null }),
    );

    expect(out.createdAt).toBe('2026-04-01T08:00:00.000Z');
  });
});

describe('formatUserMedia (full payload) — bucketEnteredAt', () => {
  it('passes the Date through unchanged (Next handles serialization)', () => {
    const ts = new Date('2026-05-05T12:34:56.789Z');
    const out = formatUserMedia(buildRow({ bucketEnteredAt: ts }));

    expect(out.bucketEnteredAt).toBe(ts);
  });

  it('returns null when the column is null', () => {
    const out = formatUserMedia(buildRow({ bucketEnteredAt: null }));

    expect(out.bucketEnteredAt).toBeNull();
  });
});

describe('Recent-window predicate — regression', () => {
  // Mirrors the predicate used by both `CountersBar.countRecent` and
  // Dashboard `case "recent"`. Lifted here as a local helper so we can
  // assert the bug-fix invariant ("a wishlist item moved to Nest today
  // appears in Recent 24h even though createdAt is much older") at a
  // pure-data level — the production predicate stays inlined per
  // REFACTORING_OPPORTUNITIES.md #7.
  function isWithinRecent(
    item: { createdAt?: string | null; bucketEnteredAt?: string | null },
    windowMs: number,
    now: number,
  ): boolean {
    const ts = item.bucketEnteredAt || item.createdAt;
    if (!ts) return false;
    return new Date(ts).getTime() >= now - windowMs;
  }

  const NOW = new Date('2026-05-05T12:00:00.000Z').getTime();
  const ONE_DAY = 86_400_000;

  it('original bug: item with stale createdAt + fresh bucketEnteredAt lands in 24h', () => {
    const fiveDaysAgo = new Date(NOW - 5 * ONE_DAY).toISOString();
    const justNow     = new Date(NOW - 1000).toISOString();

    // The exact symptom of the original report: title was wishlisted 5 days
    // ago, moved to Nest a second ago, must appear in Recent 24h.
    expect(
      isWithinRecent(
        { createdAt: fiveDaysAgo, bucketEnteredAt: justNow },
        ONE_DAY,
        NOW,
      ),
    ).toBe(true);
  });

  it('legacy row without bucketEnteredAt falls back to createdAt', () => {
    const twoHoursAgo = new Date(NOW - 2 * 3_600_000).toISOString();

    expect(
      isWithinRecent(
        { createdAt: twoHoursAgo, bucketEnteredAt: null },
        ONE_DAY,
        NOW,
      ),
    ).toBe(true);
  });

  it('empty-string bucketEnteredAt (slim mapper convention) falls back to createdAt', () => {
    const twoHoursAgo = new Date(NOW - 2 * 3_600_000).toISOString();

    expect(
      isWithinRecent(
        { createdAt: twoHoursAgo, bucketEnteredAt: '' },
        ONE_DAY,
        NOW,
      ),
    ).toBe(true);
  });

  it('returns false when both timestamps are missing', () => {
    expect(
      isWithinRecent({ createdAt: null, bucketEnteredAt: null }, ONE_DAY, NOW),
    ).toBe(false);
  });

  it('rejects items older than the window (bucket-aware)', () => {
    const twoDaysAgo = new Date(NOW - 2 * ONE_DAY).toISOString();

    expect(
      isWithinRecent(
        { createdAt: twoDaysAgo, bucketEnteredAt: twoDaysAgo },
        ONE_DAY,
        NOW,
      ),
    ).toBe(false);
  });
});
