import { describe, it, expect } from 'vitest';
import {
  overlayStatusOnMovieFromSearch,
  overlayStatusOnTopMovieItem,
  overlayStatusOnCollectionPart,
  type CollectionPart,
} from '@/lib/media-status-overlay';
import type { MovieFromSearch } from '@/types/movie';
import type { TopMovieItem } from '@/components/top-movies/top-movie-card';
import type { TLibraryStatus } from '@/types/library-status';

// Pure-function tests for the overlay helpers. Binding contract:
// `docs/architecture/media-status-architecture.md` §15. The central
// guarantee under test is the CONDITIONAL CLONE rule — same reference
// when wire fields are unchanged, new reference when they change —
// because that is what keeps React.memo effective on overlay surfaces.

const NEST:     TLibraryStatus = { inNest: true,  inWishlist: false };
const WISHLIST: TLibraryStatus = { inNest: false, inWishlist: true  };
const NONE:     TLibraryStatus = { inNest: false, inWishlist: false };
const BOTH:     TLibraryStatus = { inNest: true,  inWishlist: true  }; // malformed edge

// ────────────────────────────────────────────────────────────────────────────
// overlayStatusOnMovieFromSearch
// ────────────────────────────────────────────────────────────────────────────

function movie(overrides: Partial<MovieFromSearch> = {}): MovieFromSearch {
  return {
    id:          'tmdb-movie-603',
    tmdbId:      603,
    mediaType:   'movie',
    title:       'The Matrix',
    posterPath:  '/poster.jpg',
    releaseDate: '1999-03-31',
    inWatchList: false,
    inWishList:  false,
    ...overrides,
  } as MovieFromSearch;
}

describe('overlayStatusOnMovieFromSearch — mapping', () => {
  it('inNest → inWatchList true, inWishList false', () => {
    const result = overlayStatusOnMovieFromSearch(movie(), NEST);
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(false);
  });

  it('inWishlist → inWatchList true, inWishList true', () => {
    const result = overlayStatusOnMovieFromSearch(movie(), WISHLIST);
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(true);
  });

  it('neither → inWatchList false, inWishList false', () => {
    const result = overlayStatusOnMovieFromSearch(
      movie({ inWatchList: true, inWishList: false }),
      NONE,
    );
    expect(result.inWatchList).toBe(false);
    expect(result.inWishList).toBe(false);
  });

  it('both true → wishlist precedence (inWatchList true, inWishList true)', () => {
    const result = overlayStatusOnMovieFromSearch(movie(), BOTH);
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(true);
  });
});

describe('overlayStatusOnMovieFromSearch — conditional clone', () => {
  it('same status returns the SAME reference', () => {
    // Item already reflects Nest wire fields.
    const item = movie({ inWatchList: true, inWishList: false });
    const result = overlayStatusOnMovieFromSearch(item, NEST);
    expect(result).toBe(item);
  });

  it('changed status returns a NEW reference', () => {
    const item = movie({ inWatchList: false, inWishList: false });
    const result = overlayStatusOnMovieFromSearch(item, NEST);
    expect(result).not.toBe(item);
  });

  it('preserves all non-status fields when cloned', () => {
    const item = movie({ title: 'Heat', tmdbId: 949, id: 'tmdb-movie-949' });
    const result = overlayStatusOnMovieFromSearch(item, WISHLIST);
    expect(result.title).toBe('Heat');
    expect(result.tmdbId).toBe(949);
    expect(result.id).toBe('tmdb-movie-949');
    expect(result.posterPath).toBe('/poster.jpg');
    expect(result.releaseDate).toBe('1999-03-31');
    expect(result.mediaType).toBe('movie');
  });

  it('no-op overlay (already in wishlist) keeps reference', () => {
    const item = movie({ inWatchList: true, inWishList: true });
    expect(overlayStatusOnMovieFromSearch(item, WISHLIST)).toBe(item);
  });

  it('no-op overlay (already removed) keeps reference', () => {
    const item = movie({ inWatchList: false, inWishList: false });
    expect(overlayStatusOnMovieFromSearch(item, NONE)).toBe(item);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// overlayStatusOnTopMovieItem
// ────────────────────────────────────────────────────────────────────────────

function topItem(overrides: Partial<TopMovieItem> = {}): TopMovieItem {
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

describe('overlayStatusOnTopMovieItem — mapping', () => {
  it('inNest → { inLibrary: true, inWatchList: true, inWishList: false }', () => {
    const result = overlayStatusOnTopMovieItem(topItem(), NEST);
    expect(result.inLibrary).toBe(true);
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(false);
  });

  it('inWishlist → { inLibrary: false, inWatchList: true, inWishList: true }', () => {
    const result = overlayStatusOnTopMovieItem(topItem(), WISHLIST);
    expect(result.inLibrary).toBe(false);
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(true);
  });

  it('neither → all three false', () => {
    const result = overlayStatusOnTopMovieItem(
      topItem({ inLibrary: true, inWatchList: true, inWishList: false }),
      NONE,
    );
    expect(result.inLibrary).toBe(false);
    expect(result.inWatchList).toBe(false);
    expect(result.inWishList).toBe(false);
  });

  it('both true → wishlist precedence { inLibrary: false, inWatchList: true, inWishList: true }', () => {
    const result = overlayStatusOnTopMovieItem(topItem(), BOTH);
    expect(result.inLibrary).toBe(false);
    expect(result.inWatchList).toBe(true);
    expect(result.inWishList).toBe(true);
  });
});

describe('overlayStatusOnTopMovieItem — conditional clone', () => {
  it('same status (all three fields match) returns SAME reference', () => {
    const item = topItem({ inLibrary: true, inWatchList: true, inWishList: false });
    expect(overlayStatusOnTopMovieItem(item, NEST)).toBe(item);
  });

  it('changed status returns NEW reference', () => {
    const item = topItem({ inLibrary: false, inWatchList: false, inWishList: false });
    expect(overlayStatusOnTopMovieItem(item, NEST)).not.toBe(item);
  });

  it('detects inLibrary-only difference and clones (does NOT short-circuit on the other two)', () => {
    // inWatchList + inWishList already match Nest, but inLibrary is
    // stale-false. Must clone so inLibrary flips to true.
    const item = topItem({ inLibrary: false, inWatchList: true, inWishList: false });
    const result = overlayStatusOnTopMovieItem(item, NEST);
    expect(result).not.toBe(item);
    expect(result.inLibrary).toBe(true);
  });

  it('preserves all non-status fields when cloned', () => {
    const item = topItem({
      tmdbId: 949, mediaType: 'movie', title: 'Heat', year: '1995',
      voteAverage: 8.3, ratingRank: 1, userMediaId: 'um-1',
    });
    const result = overlayStatusOnTopMovieItem(item, WISHLIST);
    expect(result.tmdbId).toBe(949);
    expect(result.title).toBe('Heat');
    expect(result.year).toBe('1995');
    expect(result.voteAverage).toBe(8.3);
    expect(result.ratingRank).toBe(1);
    expect(result.userMediaId).toBe('um-1');
    expect(result.mediaType).toBe('movie');
  });

  it('preserves tv mediaType (composite identity field) when cloned', () => {
    const item = topItem({ tmdbId: 87108, mediaType: 'tv' });
    const result = overlayStatusOnTopMovieItem(item, NEST);
    expect(result.mediaType).toBe('tv');
    expect(result.tmdbId).toBe(87108);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// overlayStatusOnCollectionPart
// ────────────────────────────────────────────────────────────────────────────

function part(libraryOverrides: Partial<CollectionPart['libraryStatus']> = {}, partOverrides: Partial<CollectionPart> = {}): CollectionPart {
  return {
    tmdbId:      603,
    title:       'The Matrix',
    releaseDate: '1999-03-31',
    posterPath:  null,
    voteAverage: null,
    libraryStatus: {
      mediaItemId: 'mi-1',
      userMediaId: 'um-1',
      inLibrary:   false,
      inWatchList: false,
      inWishList:  false,
      ...libraryOverrides,
    },
    ...partOverrides,
  };
}

describe('overlayStatusOnCollectionPart — mapping', () => {
  it('inNest → libraryStatus { inLibrary: true, inWatchList: true, inWishList: false }', () => {
    const result = overlayStatusOnCollectionPart(part(), NEST);
    expect(result.libraryStatus.inLibrary).toBe(true);
    expect(result.libraryStatus.inWatchList).toBe(true);
    expect(result.libraryStatus.inWishList).toBe(false);
  });

  it('inWishlist → libraryStatus { inLibrary: false, inWatchList: true, inWishList: true }', () => {
    const result = overlayStatusOnCollectionPart(part(), WISHLIST);
    expect(result.libraryStatus.inLibrary).toBe(false);
    expect(result.libraryStatus.inWatchList).toBe(true);
    expect(result.libraryStatus.inWishList).toBe(true);
  });

  it('neither → libraryStatus all three false', () => {
    const result = overlayStatusOnCollectionPart(
      part({ inLibrary: true, inWatchList: true, inWishList: false }),
      NONE,
    );
    expect(result.libraryStatus.inLibrary).toBe(false);
    expect(result.libraryStatus.inWatchList).toBe(false);
    expect(result.libraryStatus.inWishList).toBe(false);
  });

  it('both true → wishlist precedence', () => {
    const result = overlayStatusOnCollectionPart(part(), BOTH);
    expect(result.libraryStatus.inLibrary).toBe(false);
    expect(result.libraryStatus.inWatchList).toBe(true);
    expect(result.libraryStatus.inWishList).toBe(true);
  });
});

describe('overlayStatusOnCollectionPart — conditional clone', () => {
  it('same status returns SAME part reference', () => {
    const p = part({ inLibrary: true, inWatchList: true, inWishList: false });
    expect(overlayStatusOnCollectionPart(p, NEST)).toBe(p);
  });

  it('same status does NOT clone the nested libraryStatus', () => {
    const p = part({ inLibrary: true, inWatchList: true, inWishList: false });
    const result = overlayStatusOnCollectionPart(p, NEST);
    expect(result.libraryStatus).toBe(p.libraryStatus); // nested reference preserved
  });

  it('changed status returns NEW part reference', () => {
    const p = part({ inLibrary: false, inWatchList: false, inWishList: false });
    expect(overlayStatusOnCollectionPart(p, NEST)).not.toBe(p);
  });

  it('changed status clones the nested libraryStatus (new reference)', () => {
    const p = part({ inLibrary: false, inWatchList: false, inWishList: false });
    const result = overlayStatusOnCollectionPart(p, NEST);
    expect(result.libraryStatus).not.toBe(p.libraryStatus);
  });

  it('preserves part fields when cloned (tmdbId, title, releaseDate, posterPath, voteAverage)', () => {
    const p = part({}, {
      tmdbId: 949, title: 'Heat', releaseDate: '1995-12-15',
      posterPath: '/heat.jpg', voteAverage: 8.3,
    });
    const result = overlayStatusOnCollectionPart(p, WISHLIST);
    expect(result.tmdbId).toBe(949);
    expect(result.title).toBe('Heat');
    expect(result.releaseDate).toBe('1995-12-15');
    expect(result.posterPath).toBe('/heat.jpg');
    expect(result.voteAverage).toBe(8.3);
  });

  it('preserves non-status libraryStatus fields when cloned (mediaItemId, userMediaId)', () => {
    const p = part({ mediaItemId: 'mi-42', userMediaId: 'um-42' });
    const result = overlayStatusOnCollectionPart(p, NEST);
    expect(result.libraryStatus.mediaItemId).toBe('mi-42');
    expect(result.libraryStatus.userMediaId).toBe('um-42');
  });

  it('detects inLibrary-only difference and clones', () => {
    const p = part({ inLibrary: false, inWatchList: true, inWishList: false });
    const result = overlayStatusOnCollectionPart(p, NEST);
    expect(result).not.toBe(p);
    expect(result.libraryStatus.inLibrary).toBe(true);
  });
});
