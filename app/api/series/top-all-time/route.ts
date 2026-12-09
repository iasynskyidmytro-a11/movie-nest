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

// ─── GET /api/series/top-all-time ─────────────────────────────────────────────
// All-time top TV series by rating. DB-only: derived from MediaItem, no
// snapshot table, no TMDB calls. Rank is positional (1..N) from a
// deterministic SQL sort (see lib/ranking-service.ts → getTopMoviesAllTime).
//
// TV is rating-only (TMDB has no revenue data for series), so there is no
// `sort` parameter. The response still carries `sort: 'rating'` so the UI can
// read the same shape as /api/movies/top-all-time: { sort, items }.

// Allowlist mirrors the movie endpoint: 10/100 are user-visible sizes; 500 is
// reserved for a deeper buffer pool and not exposed in the UI.
const ALLOWED_LIMITS = new Set<number>([10, 100, 500]);
const DEFAULT_LIMIT  = 100;

export const GET = noStore(async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const limitRaw = searchParams.get('limit');

  let limit = DEFAULT_LIMIT;
  if (limitRaw != null) {
    const parsed = parseInt(limitRaw, 10);
    if (!Number.isInteger(parsed) || !ALLOWED_LIMITS.has(parsed)) {
      return NextResponse.json(
        { error: 'Invalid limit - allowed values: 10, 100, 500' },
        { status: 400 },
      );
    }
    limit = parsed;
  }

  try {
    const entries = await getTopMoviesAllTime({
      mediaType: 'tv',
      sort:      'rating',
      limit,
    });

    // Empty corpus (or vote-count floor unmet) → empty items, not an error.
    if (entries.length === 0) {
      return NextResponse.json({ sort: 'rating', items: [] as TopMovieItem[] });
    }

    const tmdbIds = entries.map((e) => e.tmdbId);
    const libraryStatus = await getLibraryStatusByTmdbIds(
      session.user.id,
      tmdbIds,
      'tv',
    );

    const items: TopMovieItem[] = entries.map((entry) =>
      toTopMovieItem(entry, 'tv', 'rating', libraryStatus),
    );

    return NextResponse.json({ sort: 'rating', items });
  } catch (err) {
    console.error('[series/top-all-time] failed:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
});
