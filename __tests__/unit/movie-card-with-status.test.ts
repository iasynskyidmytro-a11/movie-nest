import { describe, it, expect } from 'vitest';
import { fallbackStatusFromArrays } from '@/components/movie-card-with-status';
import { buildLibraryId } from '@/lib/library-id';

// The rows of MovieSearch and DiscoverTrending carry no authoritative
// per-item libraryStatus DTO, so a card's fallback status comes from the
// summary-seeded id arrays. The MediaStatusStore overlays the latest client
// mutation on top of it per card (tested via the store suite).

describe('fallbackStatusFromArrays', () => {
  const NEST_ID = buildLibraryId(603, 'movie');     // owned in Nest
  const WISH_ID = buildLibraryId(238, 'movie');     // wishlisted
  const NONE_ID = buildLibraryId(999, 'movie');     // not in library

  const existingIds = [NEST_ID, WISH_ID]; // Nest OR Wishlist
  const wishlistIds = [WISH_ID];          // wishlist subset

  it('in Nest only (existing, not wishlist) → { inNest: true, inWishlist: false }', () => {
    expect(fallbackStatusFromArrays(NEST_ID, existingIds, wishlistIds)).toEqual({
      inNest: true,
      inWishlist: false,
    });
  });

  it('wishlisted (in both arrays) → { inNest: false, inWishlist: true } — wishlist wins', () => {
    expect(fallbackStatusFromArrays(WISH_ID, existingIds, wishlistIds)).toEqual({
      inNest: false,
      inWishlist: true,
    });
  });

  it('not in library → { inNest: false, inWishlist: false }', () => {
    expect(fallbackStatusFromArrays(NONE_ID, existingIds, wishlistIds)).toEqual({
      inNest: false,
      inWishlist: false,
    });
  });

  it('wishlist wins even if id is only in wishlistIds (defensive — existingIds should be a superset)', () => {
    expect(fallbackStatusFromArrays(WISH_ID, [], [WISH_ID])).toEqual({
      inNest: false,
      inWishlist: true,
    });
  });

  it('empty arrays (summary not loaded / failed) → all false (no false-positive "added")', () => {
    expect(fallbackStatusFromArrays(NEST_ID, [], [])).toEqual({
      inNest: false,
      inWishlist: false,
    });
  });

  it('composite identity: movie/123 and tv/123 are independent library ids', () => {
    const movie123 = buildLibraryId(123, 'movie');
    const tv123    = buildLibraryId(123, 'tv');
    // Only the movie is in Nest; the tv with the same tmdbId is not.
    const existing = [movie123];
    const wishlist: string[] = [];

    expect(fallbackStatusFromArrays(movie123, existing, wishlist)).toEqual({
      inNest: true,
      inWishlist: false,
    });
    expect(fallbackStatusFromArrays(tv123, existing, wishlist)).toEqual({
      inNest: false,
      inWishlist: false,
    });
  });
});
