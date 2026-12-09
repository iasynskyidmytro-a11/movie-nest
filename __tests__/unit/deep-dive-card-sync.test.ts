import { describe, it, expect } from 'vitest';
import { buildStatusFromCardChange } from '@/lib/deep-dive-card-sync';
import type { TopMovieItem } from '@/components/top-movies/top-movie-card';

// Pure-function tests for the wire-shape conversion at the
// `TopMovieCard.onChange` → `store.setStatus` boundary.
// `buildStatusFromCardChange` is consumed by `useTopMovieStoreStatus`
// (the per-card store binding every TopMovieCard surface uses); that
// hook's React orchestration is verified end-to-end via the original
// repro (ranking → movie → franchise → Add on card → Back through
// layers — no stale badges).

function baseItem(overrides: Partial<TopMovieItem> = {}): TopMovieItem {
  return {
    tmdbId:      603,
    mediaType:   'movie',
    title:       'The Matrix',
    year:        '1999',
    posterPath:  null,
    voteAverage: null,
    voteCount:   null,
    ratingRank:  null,
    revenueRank: null,
    revenue:     null,
    overview:    null,
    inWatchList: false,
    inWishList:  false,
    inLibrary:   false,
    userMediaId: null,
    ...overrides,
  };
}

describe('buildStatusFromCardChange — composite identity', () => {
  it('reads tmdbId + mediaType from the MERGED next state (not the pre-change current item)', () => {
    // Hypothetical: a change diff that somehow rewrote identity fields
    // (real callers never do this, but the builder must reflect the
    // merge semantics it documents — `next = { ...current, ...changes }`).
    const current = baseItem({ tmdbId: 1, mediaType: 'movie' });
    const result = buildStatusFromCardChange(current, { tmdbId: 2, mediaType: 'tv' });
    expect(result.tmdbId).toBe(2);
    expect(result.mediaType).toBe('tv');
  });

  it('preserves mediaType=tv when card is a tv title', () => {
    const current = baseItem({ tmdbId: 87108, mediaType: 'tv' });
    const result = buildStatusFromCardChange(current, { inLibrary: true, inWatchList: true, inWishList: false });
    expect(result.mediaType).toBe('tv');
    expect(result.tmdbId).toBe(87108);
  });
});

describe('buildStatusFromCardChange — TopMovieCard add-to-Nest flow', () => {
  it('not-in-library → Add to Nest: status = { inNest: true, inWishlist: false }', () => {
    // Matches TopMovieCard.addToLibrary(false) optimistic patch:
    //   onChange({ inLibrary: true, inWatchList: true, inWishList: false })
    const current = baseItem({ inLibrary: false, inWatchList: false, inWishList: false });
    const result = buildStatusFromCardChange(current, {
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
    });
    expect(result.status).toEqual({ inNest: true, inWishlist: false });
  });

  it('wishlist → Move to Nest: status = { inNest: true, inWishlist: false }', () => {
    // User is in Wishlist (inLibrary=false, inWatchList=true, inWishList=true).
    // Card sends the SAME { inLibrary: true, inWishList: false } patch.
    const current = baseItem({ inLibrary: false, inWatchList: true, inWishList: true });
    const result = buildStatusFromCardChange(current, {
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
    });
    expect(result.status).toEqual({ inNest: true, inWishlist: false });
  });
});

describe('buildStatusFromCardChange — TopMovieCard add-to-Wishlist flow', () => {
  it('not-in-library → Add to Wishlist: status = { inNest: false, inWishlist: true }', () => {
    // Matches TopMovieCard.addToLibrary(true) optimistic patch:
    //   onChange({ inLibrary: false, inWatchList: true, inWishList: true })
    const current = baseItem({ inLibrary: false, inWatchList: false, inWishList: false });
    const result = buildStatusFromCardChange(current, {
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });
    expect(result.status).toEqual({ inNest: false, inWishlist: true });
  });
});

describe('buildStatusFromCardChange — TopMovieCard rollback flow', () => {
  it('Add then rollback: derives { inNest: false, inWishlist: false } from previousState', () => {
    // After a failed performLibraryAction, TopMovieCard calls
    // onChange(previousState) where previous = pre-flip wire fields.
    // For a previously-empty row, previousState collapses to all-false.
    const current = baseItem({ inLibrary: true, inWatchList: true, inWishList: false }); // mid-optimistic
    const previous = { inLibrary: false, inWatchList: false, inWishList: false };
    const result = buildStatusFromCardChange(current, previous);
    expect(result.status).toEqual({ inNest: false, inWishlist: false });
  });

  it('Move-to-Nest rollback: derives wishlist state from previousState', () => {
    // Item was in Wishlist, user clicked Move to Nest, optimistic flip
    // happened, performLibraryAction failed. Card rolls back to previous
    // (wishlist) state via onChange(previous).
    const current = baseItem({ inLibrary: true, inWatchList: true, inWishList: false }); // mid-optimistic
    const previous = { inLibrary: false, inWatchList: true, inWishList: true };
    const result = buildStatusFromCardChange(current, previous);
    expect(result.status).toEqual({ inNest: false, inWishlist: true });
  });
});

describe('buildStatusFromCardChange — inverse-mapping correctness', () => {
  // The status derivation mirrors the inverse rule documented in
  // `docs/architecture/deep-dive-navigation.md` §5:
  //   inNest     = inLibrary && !inWishList
  //   inWishlist = inWishList

  it('inLibrary=true, inWishList=false → inNest=true', () => {
    const r = buildStatusFromCardChange(
      baseItem(),
      { inLibrary: true, inWishList: false },
    );
    expect(r.status.inNest).toBe(true);
    expect(r.status.inWishlist).toBe(false);
  });

  it('inLibrary=false, inWishList=true → inWishlist=true (Wishlist row)', () => {
    const r = buildStatusFromCardChange(
      baseItem(),
      { inLibrary: false, inWishList: true },
    );
    expect(r.status.inNest).toBe(false);
    expect(r.status.inWishlist).toBe(true);
  });

  it('inLibrary=true, inWishList=true → inNest=false (Wishlist takes precedence on conflicting input)', () => {
    // Documents the precedence: inWishList=true wins over inLibrary=true
    // in deriving inNest, matching the existing inverse rule everywhere
    // (deep-dive-movie-content, top-movies-explorer listener, etc.).
    const r = buildStatusFromCardChange(
      baseItem(),
      { inLibrary: true, inWishList: true },
    );
    expect(r.status.inNest).toBe(false);
    expect(r.status.inWishlist).toBe(true);
  });

  it('all false → both flags false (removed-from-library)', () => {
    const r = buildStatusFromCardChange(
      baseItem({ inLibrary: true, inWatchList: true }),
      { inLibrary: false, inWatchList: false, inWishList: false },
    );
    expect(r.status.inNest).toBe(false);
    expect(r.status.inWishlist).toBe(false);
  });
});

describe('buildStatusFromCardChange — partial diff semantics', () => {
  it('changes object only carrying inWishList still merges current inLibrary correctly', () => {
    // TopMovieCard sometimes sends a minimal diff. The builder must
    // merge against current so the derived status reflects post-merge
    // state, not just the diff.
    const current = baseItem({ inLibrary: true, inWatchList: true, inWishList: false });
    const result = buildStatusFromCardChange(current, { inWishList: true });
    // After merge: inLibrary=true (from current), inWishList=true (from diff)
    // → inNest = inLibrary && !inWishList = true && !true = false
    // → inWishlist = inWishList = true
    expect(result.status).toEqual({ inNest: false, inWishlist: true });
  });

  it('empty diff returns current state derivation (no-op publish for visual parity)', () => {
    const current = baseItem({ inLibrary: true, inWatchList: true, inWishList: false });
    const result = buildStatusFromCardChange(current, {});
    expect(result.status).toEqual({ inNest: true, inWishlist: false });
  });
});
