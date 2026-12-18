import { describe, it, expect } from 'vitest';
import {
  overlayStatusOnTopMovieItem,
} from '@/lib/media-status-overlay';
import type { TLibraryStatus } from '@/types/library-status';
import { IN_NEST, IN_PLANNED, NOT_IN_LIBRARY, topMovieItem } from '../helpers/media-fixtures';

// Pure-function tests for the overlay helpers. Binding contract:
// `docs/architecture/media-status-architecture.md` §15. The central
// guarantee under test is the CONDITIONAL CLONE rule — same reference
// when wire fields are unchanged, new reference when they change —
// because that is what keeps React.memo effective on overlay surfaces.

const BOTH: TLibraryStatus = { inNest: true, inWishlist: true }; // malformed edge

describe('overlayStatusOnTopMovieItem — mapping', () => {
  it('inNest → { inLibrary: true, inWatchList: true, inWishList: false }', () => {
    expect(overlayStatusOnTopMovieItem(topMovieItem(), IN_NEST))
      .toMatchObject({ inLibrary: true, inWatchList: true, inWishList: false });
  });

  it('inWishlist → { inLibrary: false, inWatchList: true, inWishList: true }', () => {
    expect(overlayStatusOnTopMovieItem(topMovieItem(), IN_PLANNED))
      .toMatchObject({ inLibrary: false, inWatchList: true, inWishList: true });
  });

  it('neither → all three false', () => {
    const item = topMovieItem({ inLibrary: true, inWatchList: true, inWishList: false });
    expect(overlayStatusOnTopMovieItem(item, NOT_IN_LIBRARY))
      .toMatchObject({ inLibrary: false, inWatchList: false, inWishList: false });
  });

  it('both true → wishlist precedence { inLibrary: false, inWatchList: true, inWishList: true }', () => {
    expect(overlayStatusOnTopMovieItem(topMovieItem(), BOTH))
      .toMatchObject({ inLibrary: false, inWatchList: true, inWishList: true });
  });
});

describe('overlayStatusOnTopMovieItem — conditional clone', () => {
  it('same status (all three fields match) returns SAME reference', () => {
    const item = topMovieItem({ inLibrary: true, inWatchList: true, inWishList: false });
    expect(overlayStatusOnTopMovieItem(item, IN_NEST)).toBe(item);
  });

  it('changed status returns NEW reference', () => {
    const item = topMovieItem({ inLibrary: false, inWatchList: false, inWishList: false });
    expect(overlayStatusOnTopMovieItem(item, IN_NEST)).not.toBe(item);
  });

  it('detects inLibrary-only difference and clones (does NOT short-circuit on the other two)', () => {
    // inWatchList + inWishList already match Nest, but inLibrary is
    // stale-false. Must clone so inLibrary flips to true.
    const item = topMovieItem({ inLibrary: false, inWatchList: true, inWishList: false });
    const result = overlayStatusOnTopMovieItem(item, IN_NEST);
    expect(result).not.toBe(item);
    expect(result.inLibrary).toBe(true);
  });

  it('preserves all non-status fields when cloned', () => {
    const own = {
      tmdbId: 949, mediaType: 'movie', title: 'Heat', year: '1995',
      voteAverage: 8.3, ratingRank: 1, userMediaId: 'um-1',
    } as const;
    expect(overlayStatusOnTopMovieItem(topMovieItem(own), IN_PLANNED)).toMatchObject(own);
  });

  it('preserves tv mediaType (composite identity field) when cloned', () => {
    const item = topMovieItem({ tmdbId: 87108, mediaType: 'tv' });
    expect(overlayStatusOnTopMovieItem(item, IN_NEST)).toMatchObject({ tmdbId: 87108, mediaType: 'tv' });
  });
});
