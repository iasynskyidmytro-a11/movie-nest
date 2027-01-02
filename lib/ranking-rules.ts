// Which periods have a top and how long it is. The Top page, the routes, the
// builder and the scripts read it here. The browser loads this file, so it has
// no database and no TMDb in it.

import type { RankingSort } from '@/lib/ranking-service';

/**
 * The first release year with a top of movies. Top Rated starts later: in most
 * years before 1950 too few films have the votes to fill it.
 */
export const FIRST_MOVIE_YEAR: Record<RankingSort, number> = { rating: 1950, revenue: 1920 };

/** The most places of a top of one year or one decade. It holds fewer when fewer titles qualify. */
export const PERIOD_TOP_SIZE = { rating: 30, revenue: 100 } as const satisfies Record<RankingSort, number>;

/** The most places of an all-time top. */
export const ALL_TIME_TOP_SIZE = 100;

/** What the Top page opens by itself is a year with at least so many titles. */
export const DEFAULT_YEAR_MIN_TITLES = 10;
