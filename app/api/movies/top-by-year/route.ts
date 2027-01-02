import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { getLibraryStatusByTmdbIds } from '@/lib/media-item-service';
import {
  getLatestFilledTop,
  getTopMoviesByYear,
  toTopMovieItem,
  type RankingSnapshotEntry,
  type TopMovieItem,
} from '@/lib/ranking-service';
import { FIRST_MOVIE_YEAR, INVALID_SORT, isSortOf, type RankingSort } from '@/lib/ranking-rules';
import { noStore } from '@/lib/no-store';

// ─── GET /api/movies/top-by-year ──────────────────────────────────────────────
// Top N movies of one release year, by any of the kinds of a top of movies
// (SORTS_OF). Read-only: no MediaItem or UserMedia rows are created; the user's
// library status is layered on with one batched lookup.
//
// Without `year`: the top of the latest year that is filled enough to open by
// itself (getLatestFilledTop). The answer names the year.
//
// Source: for Top Rated and Top Grossing the TopMovieRanking snapshot built by the
// offline ranking backfill, joined with MediaItem; for the others MediaItem alone.
// TMDb is never asked: a year without a snapshot (a new or a future one) is an
// empty list, and a line in the log says that it is missing.

const MAX_YEAR = new Date().getFullYear() + 5;

// Strict allowlist for the `limit` query param: Top 10 (poster grid), Top 30 (the
// list) and 100, the stored places of Top Grossing, which the UI does not ask for.
// Exposing a continuous range would invite cache-key fragmentation and accidental
// large reads. A limit above the length of a top gives the whole top.
const ALLOWED_LIMITS = new Set<number>([10, 30, 100]);
const DEFAULT_LIMIT  = 10;

export const GET = noStore(async function GET(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const yearRaw = searchParams.get('year');
  const sortRaw = searchParams.get('sort');

  if (yearRaw != null && !/^\d{4}$/.test(yearRaw)) {
    return NextResponse.json(
      { error: 'Invalid year - expected 4-digit number' },
      { status: 400 },
    );
  }

  if (!isSortOf('movie', sortRaw)) {
    return NextResponse.json({ error: INVALID_SORT.movie }, { status: 400 });
  }
  const sort = sortRaw;

  const askedYear = yearRaw == null ? null : parseInt(yearRaw, 10);
  const firstYear = FIRST_MOVIE_YEAR[sort];
  if (askedYear != null && (askedYear < firstYear || askedYear > MAX_YEAR)) {
    return NextResponse.json(
      { error: `Year out of range - expected ${firstYear}..${MAX_YEAR}` },
      { status: 400 },
    );
  }

  const limitRaw = searchParams.get('limit');
  let limit = DEFAULT_LIMIT;
  if (limitRaw != null) {
    const parsed = parseInt(limitRaw, 10);
    if (!Number.isInteger(parsed) || !ALLOWED_LIMITS.has(parsed)) {
      return NextResponse.json(
        { error: 'Invalid limit - allowed values: 10, 30, 100' },
        { status: 400 },
      );
    }
    limit = parsed;
  }

  let top: { year: number; entries: RankingSnapshotEntry[] | null };
  try {
    top = askedYear == null
      ? await getLatestFilledTop({ sort, limit })
      : { year: askedYear, entries: await getTopMoviesByYear({ year: askedYear, mediaType: 'movie', sort, limit }) };
  } catch (err) {
    logError('[top-by-year] read failed', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }

  const { year, entries } = top;
  if (entries == null) {
    console.warn('No TopMovieRanking snapshot:', year, sort);
    return NextResponse.json({ year: String(year), sort, items: [] });
  }

  try {
    return await respondWith(userId, String(year), sort, entries);
  } catch (err) {
    logError('[top-by-year] response build failed', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
});

async function respondWith(
  userId: string,
  year: string,
  sort: RankingSort,
  entries: RankingSnapshotEntry[],
): Promise<NextResponse> {
  const tmdbIds = entries.map((s) => s.tmdbId);
  const libraryStatus = await getLibraryStatusByTmdbIds(userId, tmdbIds, 'movie');

  const items: TopMovieItem[] = entries.map((entry) =>
    toTopMovieItem(entry, 'movie', sort, libraryStatus),
  );

  return NextResponse.json({
    year,
    sort,
    items,
  });
}
