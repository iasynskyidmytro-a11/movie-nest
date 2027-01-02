import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { getLibraryStatusByTmdbIds } from '@/lib/media-item-service';
import {
  getTopMoviesAllTime,
  toTopMovieItem,
  type TopMovieItem,
} from '@/lib/ranking-service';
import { INVALID_SORT, isSortOf } from '@/lib/ranking-rules';
import { noStore } from '@/lib/no-store';

// ─── GET /api/series/top-all-time ─────────────────────────────────────────────
// All-time top TV series by rating or, with `sort=votes`, by the number of votes.
// DB-only: derived from MediaItem, no snapshot table, no TMDB calls. Rank is
// positional (1..N) from a deterministic SQL sort (see lib/ranking-service.ts →
// getTopMoviesAllTime). The response has the shape of /api/movies/top-all-time:
// { sort, items }.

// Allowlist mirrors the movie endpoint: 10/100 are user-visible sizes; 500 is
// reserved for a deeper buffer pool and not exposed in the UI.
const ALLOWED_LIMITS = new Set<number>([10, 100, 500]);
const DEFAULT_LIMIT  = 100;

export const GET = noStore(async function GET(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const limitRaw = searchParams.get('limit');
  const sort     = searchParams.get('sort') ?? 'rating';

  if (!isSortOf('tv', sort)) {
    return NextResponse.json({ error: INVALID_SORT.tv }, { status: 400 });
  }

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
      sort,
      limit,
    });

    // Empty corpus (or vote-count floor unmet) → empty items, not an error.
    if (entries.length === 0) {
      return NextResponse.json({ sort, items: [] as TopMovieItem[] });
    }

    const tmdbIds = entries.map((e) => e.tmdbId);
    const libraryStatus = await getLibraryStatusByTmdbIds(
      userId,
      tmdbIds,
      'tv',
    );

    const items: TopMovieItem[] = entries.map((entry) =>
      toTopMovieItem(entry, 'tv', sort, libraryStatus),
    );

    return NextResponse.json({ sort, items });
  } catch (err) {
    logError('[series/top-all-time] failed', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
});
