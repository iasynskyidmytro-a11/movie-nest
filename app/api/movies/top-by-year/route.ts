import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { discoverMoviesByYear } from '@/lib/tmdb';
import { getLibraryStatusByTmdbIds } from '@/lib/media-item-service';
import {
  getTopMoviesByYear,
  toTopMovieItem,
  type RankingSnapshotEntry,
  type TopMovieItem,
} from '@/lib/ranking-service';
import { noStore } from '@/lib/no-store';
import type { TmdbList, TmdbListItem } from '@/types/tmdb';

// ─── GET /api/movies/top-by-year ──────────────────────────────────────────────
// Top N movies of one release year, by TMDb rating or revenue. Read-only: no
// MediaItem or UserMedia rows are created; the user's library status is
// layered on with one batched lookup.
//
// Source: the TopMovieRanking snapshot built by the offline ranking backfill,
// joined with MediaItem; no TMDB call when a snapshot exists. The TMDB
// fallback covers a missing snapshot (e.g. a future year) and logs loudly so
// monitoring sees it; no read path should rely on it.

const MIN_YEAR = 1920;
const MAX_YEAR = new Date().getFullYear() + 5;

// Strict allowlist for the `limit` query param. UI surfaces only Top 10
// (poster grid) and Top 100 (vertical list) — exposing a continuous range
// would invite cache-key fragmentation and accidental large reads.
const ALLOWED_LIMITS = new Set<number>([10, 100]);
const DEFAULT_LIMIT  = 10;

export const GET = noStore(async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const yearRaw = searchParams.get('year');
  const sortRaw = searchParams.get('sort');

  if (!yearRaw || !/^\d{4}$/.test(yearRaw)) {
    return NextResponse.json(
      { error: 'Invalid year - expected 4-digit number' },
      { status: 400 },
    );
  }
  const year = parseInt(yearRaw, 10);
  if (year < MIN_YEAR || year > MAX_YEAR) {
    return NextResponse.json(
      { error: `Year out of range - expected ${MIN_YEAR}..${MAX_YEAR}` },
      { status: 400 },
    );
  }

  if (sortRaw !== 'rating' && sortRaw !== 'revenue') {
    return NextResponse.json(
      { error: 'Invalid sort - expected "rating" or "revenue"' },
      { status: 400 },
    );
  }
  const sort: 'rating' | 'revenue' = sortRaw;

  const limitRaw = searchParams.get('limit');
  let limit = DEFAULT_LIMIT;
  if (limitRaw != null) {
    const parsed = parseInt(limitRaw, 10);
    if (!Number.isInteger(parsed) || !ALLOWED_LIMITS.has(parsed)) {
      return NextResponse.json(
        { error: 'Invalid limit - allowed values: 10, 100' },
        { status: 400 },
      );
    }
    limit = parsed;
  }

  // ─── Snapshot path (DB-first) ───────────────────────────────────────────────
  let snapshot: RankingSnapshotEntry[] | null;
  try {
    snapshot = await getTopMoviesByYear({ year, mediaType: 'movie', sort, limit });
  } catch (err) {
    console.error('[top-by-year] snapshot read failed:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }

  if (snapshot != null) {
    console.log('TopMovieRanking snapshot used:', year, sort);
    try {
      return await respondFromSnapshot(session.user.id, yearRaw, sort, snapshot);
    } catch (err) {
      console.error('[top-by-year] snapshot response build failed:', err);
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
  }

  // ─── Fallback path (TMDB discover) ──────────────────────────────────────────
  // Reached only when no snapshot rows exist for (year, sort). Backfill
  // covers 1874→current; expected fallback triggers are future years and
  // brand-new years not yet rebuilt.
  console.warn('Fallback to TMDB discover:', year, sort);
  try {
    return await respondFromTmdbDiscover(session.user.id, yearRaw, year, sort, limit);
  } catch (err) {
    console.error('[top-by-year] fallback build failed:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
});

// ─── Snapshot → TopMovieItem[] ────────────────────────────────────────────────
async function respondFromSnapshot(
  userId: string,
  yearRaw: string,
  sort: 'rating' | 'revenue',
  snapshot: RankingSnapshotEntry[],
): Promise<NextResponse> {
  const tmdbIds = snapshot.map((s) => s.tmdbId);
  const libraryStatus = await getLibraryStatusByTmdbIds(userId, tmdbIds, 'movie');

  const items: TopMovieItem[] = snapshot.map((entry) =>
    toTopMovieItem(entry, 'movie', sort, libraryStatus),
  );

  return NextResponse.json({
    year:  yearRaw,
    sort,
    items,
  });
}

// ─── Fallback: TMDB discover → TopMovieItem[] ────────────────────────────────
// For a (year, sort) without a snapshot, e.g. a future year typed into the
// URL. TMDB /discover/movie returns 20 rows per page and only page 1 is
// fetched, so `limit=100` yields at most 20 items: acceptable for a degraded
// path; paginate here if a full Top 100 is ever needed.
async function respondFromTmdbDiscover(
  userId: string,
  yearRaw: string,
  year: number,
  sort: 'rating' | 'revenue',
  limit: number,
): Promise<NextResponse> {
  let discover: TmdbList<TmdbListItem>;
  try {
    discover = await discoverMoviesByYear({ year, sort });
  } catch (err) {
    console.error('[top-by-year] TMDb discover failed:', err);
    return NextResponse.json(
      { error: 'TMDb request failed' },
      { status: 502 },
    );
  }

  const results = Array.isArray(discover?.results) ? discover.results : [];
  const top = results.slice(0, limit);

  const tmdbIds = top
    .map((r) => (typeof r?.id === 'number' ? r.id : null))
    .filter((v): v is number => v != null);

  const libraryStatus = await getLibraryStatusByTmdbIds(userId, tmdbIds, 'movie');

  // Batched MediaItem read for revenue numbers — only on the revenue tab.
  // Misses (row absent or revenue NULL) stay null.
  const revenueByTmdbId = new Map<number, number>();
  if (sort === 'revenue' && tmdbIds.length > 0) {
    const rows = await prisma.mediaItem.findMany({
      where:  { tmdbId: { in: tmdbIds }, mediaType: 'movie' },
      select: { tmdbId: true, revenue: true },
    });
    for (const r of rows) {
      if (r.revenue != null) {
        revenueByTmdbId.set(r.tmdbId, Number(r.revenue));
      }
    }
  }

  // For revenue, drop candidates without real box-office data, the same
  // invariant the snapshot builder enforces: in sparse years, where the
  // snapshot is empty on purpose, the fallback would otherwise list rows
  // with NULL revenue. The user sees an honest empty list instead.
  const candidateRows = sort === 'revenue'
    ? top.filter((r) => typeof r?.id === 'number' && revenueByTmdbId.has(r.id))
    : top;

  const items: TopMovieItem[] = candidateRows.map((r, index) => {
    const tmdbId = typeof r?.id === 'number' ? r.id : 0;
    const status = libraryStatus.get(tmdbId);
    const releaseDate: string | null =
      typeof r?.release_date === 'string' ? r.release_date : null;
    const yearStr =
      releaseDate && releaseDate.length >= 4 ? releaseDate.substring(0, 4) : null;

    return {
      tmdbId,
      mediaType:   'movie',
      title:       typeof r?.title === 'string' ? r.title : '',
      year:        yearStr,
      posterPath:  typeof r?.poster_path === 'string' ? r.poster_path : null,
      backdropPath: typeof r?.backdrop_path === 'string' ? r.backdrop_path : null,
      voteAverage: typeof r?.vote_average === 'number' ? r.vote_average : null,
      voteCount:   typeof r?.vote_count === 'number' ? r.vote_count : null,
      ratingRank:  sort === 'rating'  ? index + 1 : null,
      revenueRank: sort === 'revenue' ? index + 1 : null,
      revenue:     sort === 'revenue' ? revenueByTmdbId.get(tmdbId) ?? null : null,
      overview:
        typeof r?.overview === 'string' && r.overview.length > 0 ? r.overview : null,
      inWatchList: status?.inWatchList ?? false,
      inWishList:  status?.inWishList  ?? false,
      inLibrary:   status != null,
      userMediaId: status?.userMediaId ?? null,
    };
  });

  return NextResponse.json({
    year:  yearRaw,
    sort,
    items,
  });
}
