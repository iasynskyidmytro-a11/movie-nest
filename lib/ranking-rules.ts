// Which periods have a top and how long it is. The Top page, the routes, the
// builder and the scripts read it here. The browser loads this file, so it has
// no database and no TMDb in it.

import type { MediaTypeKey } from '@/lib/media-item-service';

/**
 * What a top goes by: TMDb's rating, the number of votes, the revenue, the revenue
 * minus the budget, and that difference as a part of the budget.
 */
const RANKING_SORTS = ['rating', 'votes', 'revenue', 'profit', 'roi'] as const;
export type RankingSort = typeof RANKING_SORTS[number];

/**
 * The tops of a year or a decade that are stored in TopMovieRanking. The people
 * leaderboard counts every row of that table, so no other kind may enter it. The
 * others are read from the catalogue.
 */
export type StoredSort = Extract<RankingSort, 'rating' | 'revenue'>;

/** The tops of movies or of series. TMDb has no budget and no revenue of a series. */
export const SORTS_OF: Record<MediaTypeKey, readonly RankingSort[]> = {
  movie: RANKING_SORTS,
  tv:    ['rating', 'votes'],
};

export function isSortOf(mediaType: MediaTypeKey, sort: string | null): sort is RankingSort {
  return (SORTS_OF[mediaType] as readonly (string | null)[]).includes(sort);
}

/** What the routes answer to any other kind. */
export const INVALID_SORT: Record<MediaTypeKey, string> = {
  movie: `Invalid sort - allowed values: ${SORTS_OF.movie.join(', ')}`,
  tv:    `Invalid sort - allowed values: ${SORTS_OF.tv.join(', ')}`,
};

/**
 * The first release year with a top of movies. All but Top Grossing start later: in
 * most years before 1950 too few films have the votes to fill them.
 */
export const FIRST_MOVIE_YEAR: Record<RankingSort, number> = { rating: 1950, votes: 1950, revenue: 1920, profit: 1950, roi: 1950 };

/** The most places that a top of one year or one decade shows. It holds fewer when fewer titles qualify. */
export const PERIOD_TOP_SIZE = 30;

/** The most places of it that are stored: the people leaderboard counts 100 of Top Grossing. */
export const STORED_TOP_SIZE: Record<StoredSort, number> = { rating: PERIOD_TOP_SIZE, revenue: 100 };

/** The most places of an all-time top. */
export const ALL_TIME_TOP_SIZE = 100;

/** What the Top page opens by itself is a year with at least so many titles. */
export const DEFAULT_YEAR_MIN_TITLES = 10;
