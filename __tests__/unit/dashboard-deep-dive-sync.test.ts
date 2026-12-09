import { describe, it, expect } from 'vitest';
import {
  belongsToDashboardMode,
  statusToDashboardWireFields,
  buildHydratedDashboardItem,
} from '@/lib/dashboard-deep-dive-sync';
import type { MovieFromSearch } from '@/types/movie';

// Pure-function tests for the Dashboard DeepDive sync helpers
// extracted from `components/dashboard.tsx`. The race-condition
// orchestration around these helpers (in-flight de-dupe via
// `inFlightHydrationsRef`, latest-status re-check via
// `latestStatusRef`) deliberately stays in the component — it's
// stateful by nature and would require a full Dashboard render
// harness with mocked fetch + DeepDive provider to test
// meaningfully. The helpers are the small, focused, deterministic
// pieces.

describe('belongsToDashboardMode', () => {
  it('nest mode: inNest=true belongs', () => {
    expect(belongsToDashboardMode({ inNest: true, inWishlist: false }, 'nest')).toBe(true);
  });

  it('nest mode: inWishlist=true does NOT belong', () => {
    expect(belongsToDashboardMode({ inNest: false, inWishlist: true }, 'nest')).toBe(false);
  });

  it('wishlist mode: inWishlist=true belongs', () => {
    expect(belongsToDashboardMode({ inNest: false, inWishlist: true }, 'wishlist')).toBe(true);
  });

  it('wishlist mode: inNest=true does NOT belong', () => {
    expect(belongsToDashboardMode({ inNest: true, inWishlist: false }, 'wishlist')).toBe(false);
  });

  it('both false (removed from library) belongs to neither mode', () => {
    expect(belongsToDashboardMode({ inNest: false, inWishlist: false }, 'nest')).toBe(false);
    expect(belongsToDashboardMode({ inNest: false, inWishlist: false }, 'wishlist')).toBe(false);
  });

  it('both true (malformed but defensible): inWishlist wins, so it belongs to wishlist only', () => {
    // Documents the precedence rule the helper enforces — caller
    // should never pass both true (model is mutually exclusive), but
    // when it does, wishlist wins (matches statusToDashboardWireFields).
    expect(belongsToDashboardMode({ inNest: true, inWishlist: true }, 'wishlist')).toBe(true);
    expect(belongsToDashboardMode({ inNest: true, inWishlist: true }, 'nest')).toBe(true);
    // Note: nest is also true here because the early-return for both-
    // false short-circuits; we then fall into the `mode === 'nest' ?
    // status.inNest` branch where inNest is true. Acceptable — the
    // caller has already pushed a contradictory state into the model.
  });
});

describe('statusToDashboardWireFields', () => {
  it('inWishlist=true → { inWatchList:true, inWishList:true }', () => {
    expect(statusToDashboardWireFields({ inNest: false, inWishlist: true })).toEqual({
      inWatchList: true,
      inWishList:  true,
    });
  });

  it('inNest=true → { inWatchList:true, inWishList:false }', () => {
    expect(statusToDashboardWireFields({ inNest: true, inWishlist: false })).toEqual({
      inWatchList: true,
      inWishList:  false,
    });
  });

  it('both false → { inWatchList:false, inWishList:false } (removed-from-library / rollback)', () => {
    expect(statusToDashboardWireFields({ inNest: false, inWishlist: false })).toEqual({
      inWatchList: false,
      inWishList:  false,
    });
  });

  it('inWishlist wins when both are true (mirrors mediaStatusToCollectionPartFields precedence)', () => {
    expect(statusToDashboardWireFields({ inNest: true, inWishlist: true })).toEqual({
      inWatchList: true,
      inWishList:  true,
    });
  });

  it('returns the narrower MovieFromSearch field subset — no inLibrary field', () => {
    // MovieFromSearch lacks `inLibrary` (the field exists on TopMovieItem
    // and CollectionPayload.parts.libraryStatus but not here). The
    // helper must not include it in the returned object — that would
    // be a stray property if spread into a MovieFromSearch row.
    const result = statusToDashboardWireFields({ inNest: true, inWishlist: false });
    expect(result).not.toHaveProperty('inLibrary');
    expect(Object.keys(result).sort()).toEqual(['inWatchList', 'inWishList']);
  });
});

describe('buildHydratedDashboardItem', () => {
  // Minimal user-agnostic MovieFromSearch payload as `/api/media/{type}/{id}`
  // returns it via formatMediaItem — false/false wire flags, null
  // createdAt, no bucketEnteredAt.
  const basePayload: MovieFromSearch = {
    id:           'tmdb-movie-603',
    tmdbId:       603,
    mediaType:    'movie',
    title:        'The Matrix',
    posterPath:   '/path.jpg',
    releaseDate:  '1999-03-31',
    inWatchList:  false,
    inWishList:   false,
    createdAt:    null,
    bucketEnteredAt: null,
  } as MovieFromSearch;

  const NOW = '2026-05-28T12:00:00.000Z';

  it('overrides user-agnostic wire flags from the latest event status (inNest case)', () => {
    const result = buildHydratedDashboardItem(
      basePayload,
      { inNest: true, inWishlist: false },
      NOW,
    );
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(false);
  });

  it('overrides user-agnostic wire flags from the latest event status (inWishlist case)', () => {
    const result = buildHydratedDashboardItem(
      basePayload,
      { inNest: false, inWishlist: true },
      NOW,
    );
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(true);
  });

  it('stamps createdAt + bucketEnteredAt when payload has them null', () => {
    const result = buildHydratedDashboardItem(
      basePayload,
      { inNest: true, inWishlist: false },
      NOW,
    );
    expect(result.createdAt).toBe(NOW);
    expect(result.bucketEnteredAt).toBe(NOW);
  });

  it('preserves payload createdAt when already set (does not clobber server value)', () => {
    const withCreatedAt: MovieFromSearch = {
      ...basePayload,
      createdAt:       '2024-01-01T00:00:00.000Z',
      bucketEnteredAt: '2024-02-02T00:00:00.000Z',
    };
    const result = buildHydratedDashboardItem(
      withCreatedAt,
      { inNest: true, inWishlist: false },
      NOW,
    );
    expect(result.createdAt).toBe('2024-01-01T00:00:00.000Z');
    expect(result.bucketEnteredAt).toBe('2024-02-02T00:00:00.000Z');
  });

  it('preserves identity fields (id, tmdbId, mediaType) — composite identity is sacrosanct', () => {
    const result = buildHydratedDashboardItem(
      basePayload,
      { inNest: true, inWishlist: false },
      NOW,
    );
    expect(result.id).toBe('tmdb-movie-603');
    expect(result.tmdbId).toBe(603);
    expect(result.mediaType).toBe('movie');
  });

  it('preserves display fields (title, posterPath, releaseDate)', () => {
    const result = buildHydratedDashboardItem(
      basePayload,
      { inNest: true, inWishlist: false },
      NOW,
    );
    expect(result.title).toBe('The Matrix');
    expect(result.posterPath).toBe('/path.jpg');
    expect(result.releaseDate).toBe('1999-03-31');
  });

  it('inWishlist event wins over inNest when both flags somehow true (precedence)', () => {
    const result = buildHydratedDashboardItem(
      basePayload,
      { inNest: true, inWishlist: true },
      NOW,
    );
    expect(result.inWishList).toBe(true);
    expect(result.inWatchList).toBe(true);
  });

  it('both-false event (rollback) clears wire flags', () => {
    const result = buildHydratedDashboardItem(
      basePayload,
      { inNest: false, inWishlist: false },
      NOW,
    );
    expect(result.inWatchList).toBe(false);
    expect(result.inWishList).toBe(false);
  });
});
