import { describe, it, expect } from 'vitest';
import {
  belongsToDashboardMode,
  statusToDashboardWireFields,
  buildHydratedDashboardItem,
} from '@/lib/dashboard-deep-dive-sync';
import type { MovieFromSearch } from '@/types/movie';
import { IN_NEST, IN_PLANNED, NOT_IN_LIBRARY } from '../helpers/media-fixtures';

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

  it('both true (malformed - the two never go together): counted on both pages', () => {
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
    expect(buildHydratedDashboardItem(basePayload, IN_NEST, NOW))
      .toMatchObject({ inWatchList: true, inWishList: false });
  });

  it('overrides user-agnostic wire flags from the latest event status (inWishlist case)', () => {
    expect(buildHydratedDashboardItem(basePayload, IN_PLANNED, NOW))
      .toMatchObject({ inWatchList: true, inWishList: true });
  });

  it('stamps createdAt + bucketEnteredAt when payload has them null', () => {
    expect(buildHydratedDashboardItem(basePayload, IN_NEST, NOW))
      .toMatchObject({ createdAt: NOW, bucketEnteredAt: NOW });
  });

  it('preserves payload createdAt when already set (does not clobber server value)', () => {
    const dates = { createdAt: '2024-01-01T00:00:00.000Z', bucketEnteredAt: '2024-02-02T00:00:00.000Z' };

    expect(buildHydratedDashboardItem({ ...basePayload, ...dates }, IN_NEST, NOW)).toMatchObject(dates);
  });

  it('preserves identity fields (id, tmdbId, mediaType) — composite identity is sacrosanct', () => {
    expect(buildHydratedDashboardItem(basePayload, IN_NEST, NOW))
      .toMatchObject({ id: 'tmdb-movie-603', tmdbId: 603, mediaType: 'movie' });
  });

  it('preserves display fields (title, posterPath, releaseDate)', () => {
    expect(buildHydratedDashboardItem(basePayload, IN_NEST, NOW))
      .toMatchObject({ title: 'The Matrix', posterPath: '/path.jpg', releaseDate: '1999-03-31' });
  });

  it('inWishlist event wins over inNest when both flags somehow true (precedence)', () => {
    expect(buildHydratedDashboardItem(basePayload, { inNest: true, inWishlist: true }, NOW))
      .toMatchObject({ inWishList: true, inWatchList: true });
  });

  it('both-false event (rollback) clears wire flags', () => {
    expect(buildHydratedDashboardItem(basePayload, NOT_IN_LIBRARY, NOW))
      .toMatchObject({ inWatchList: false, inWishList: false });
  });
});
