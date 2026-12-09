import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getLibraryStatusByTmdbIds } from '@/lib/media-item-service';
import {
  getTopMoviesAllTime,
  toTopMovieItem,
  type TopMovieItem,
} from '@/lib/ranking-service';
import { noStore } from '@/lib/no-store';

// ─── GET /api/movies/top-all-time ────────────────────────────────────────────
// All-time top movies by rating or revenue, DB-only: derived from MediaItem,
// no snapshot table, no TMDB calls. Rank is positional (1..N) over a
// deterministic SQL sort with explicit tiebreakers (lib/ranking-service.ts).
//
// Response: { sort, items: TopMovieItem[] } - the shape of
// /api/movies/top-by-year without the envelope's `year`; each item still
// carries its own release year.

// The sizes of /api/movies/top-by-year (Top 10 grid, Top 100 list) plus 500
// as a deeper pool for Discover Suggestions. A continuous range would invite
// cache-key fragmentation and accidental large reads.
const ALLOWED_LIMITS = new Set<number>([10, 100, 500]);
const DEFAULT_LIMIT  = 100;

export const GET = noStore(async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const sortRaw  = searchParams.get('sort');
  const limitRaw = searchParams.get('limit');

  if (sortRaw !== 'rating' && sortRaw !== 'revenue') {
    return NextResponse.json(
      { error: 'Invalid sort - expected "rating" or "revenue"' },
      { status: 400 },
    );
  }
  const sort: 'rating' | 'revenue' = sortRaw;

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

  try {
    const entries = await getTopMoviesAllTime({ mediaType: 'movie', sort, limit });

    // Empty catalog (or vote-count floor unmet) → empty items, not an error.
    if (entries.length === 0) {
      return NextResponse.json({ sort, items: [] as TopMovieItem[] });
    }

    const tmdbIds = entries.map((e) => e.tmdbId);
    const libraryStatus = await getLibraryStatusByTmdbIds(
      session.user.id,
      tmdbIds,
      'movie',
    );

    const items: TopMovieItem[] = entries.map((entry) =>
      toTopMovieItem(entry, 'movie', sort, libraryStatus),
    );

    return NextResponse.json({ sort, items });
  } catch (err) {
    console.error('[top-all-time] failed:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
});
