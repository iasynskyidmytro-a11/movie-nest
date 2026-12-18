import type { TopMovieItem } from '@/components/top-movies/top-movie-card';
import type { CollectionPayloadPart } from '@/types/collection';
import type { TLibraryStatus } from '@/types/library-status';

// The objects the tests of the library status pass around. A builder gives a
// title that is not in the library; a test names only what it is about.

// The place of a title in the library, as the status store keeps it.
export const IN_NEST:        TLibraryStatus = { inNest: true,  inWishlist: false };
export const IN_PLANNED:     TLibraryStatus = { inNest: false, inWishlist: true  };
export const NOT_IN_LIBRARY: TLibraryStatus = { inNest: false, inWishlist: false };

// A card of a ranking (Top by year, Top by decade). The Matrix, a movie,
// unless the test says otherwise.
export function topMovieItem(changes: Partial<TopMovieItem> = {}): TopMovieItem {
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
    ...changes,
  };
}

// A film of a franchise, as GET /api/collections/[id] lists it.
export function collectionPart(
  tmdbId: number,
  status: Partial<CollectionPayloadPart['libraryStatus']> = {},
): CollectionPayloadPart {
  return {
    tmdbId,
    title:       `Part ${tmdbId}`,
    releaseDate: null,
    posterPath:  null,
    voteAverage: null,
    libraryStatus: {
      mediaItemId: null,
      userMediaId: null,
      inLibrary:   false,
      inWatchList: false,
      inWishList:  false,
      ...status,
    },
  };
}
