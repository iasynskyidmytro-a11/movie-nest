// A TMDb collection part → `TopMovieCard`'s `TopMovieItem`, shared by every
// consumer of the collection parts list.
//
// `mediaType: 'movie'` is hard-coded here and nowhere else: TMDb collections
// (`belongs_to_collection`) are movie-only, and that stays a data-layer fact;
// downstream code reads `item.mediaType`.

import type { CollectionPayload } from '@/types/collection';
import type { TopMovieItem } from '@/components/top-movies/top-movie-card';

export function collectionPartToTopMovieItem(
  p: CollectionPayload['parts'][number],
): TopMovieItem {
  return {
    tmdbId:      p.tmdbId,
    mediaType:   'movie',
    title:       p.title,
    year:        p.releaseDate ? p.releaseDate.substring(0, 4) : null,
    posterPath:  p.posterPath,
    voteAverage: p.voteAverage,
    voteCount:   null,
    ratingRank:  null,
    revenueRank: null,
    revenue:     null,
    overview:    null,
    inWatchList: p.libraryStatus.inWatchList,
    inWishList:  p.libraryStatus.inWishList,
    inLibrary:   p.libraryStatus.inLibrary,
    userMediaId: p.libraryStatus.userMediaId,
  };
}
