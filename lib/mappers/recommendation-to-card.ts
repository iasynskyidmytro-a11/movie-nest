// A TMDb recommendation → `TopMovieCard`'s `TopMovieItem`, shared by every
// consumer of the recommendations payload.
//
// Unlike `collection-part-to-card.ts`, `mediaType` is read off the item:
// recommendations for a TV source are TV, and identity is the composite
// (mediaType, tmdbId).
//
// Ranking fields stay null: recommendations carry relevance order, not a
// rating or revenue rank, and TopMovieCard renders no badge when both are null.

import type { RecommendationItem } from '@/types/recommendations';
import type { TopMovieItem } from '@/components/top-movies/top-movie-card';

export function recommendationToTopMovieItem(r: RecommendationItem): TopMovieItem {
  return {
    tmdbId:      r.tmdbId,
    mediaType:   r.mediaType,
    title:       r.title,
    year:        r.releaseDate ? r.releaseDate.substring(0, 4) : null,
    posterPath:  r.posterPath,
    voteAverage: r.voteAverage,
    voteCount:   r.voteCount,
    ratingRank:  null,
    revenueRank: null,
    revenue:     null,
    overview:    null,
    inWatchList: r.libraryStatus.inWatchList,
    inWishList:  r.libraryStatus.inWishList,
    inLibrary:   r.libraryStatus.inLibrary,
    userMediaId: r.libraryStatus.userMediaId,
  };
}
