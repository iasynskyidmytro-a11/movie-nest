import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { getLibraryStatusByTmdbIds } from '@/lib/media-item-service';
import {
  getTopMoviesByYear,
  toTopMovieItem,
  type TopMovieItem,
} from '@/lib/ranking-service';
import { isDecade, SUPPORTED_DECADES } from '@/lib/decade';
import { INVALID_SORT, isSortOf } from '@/lib/ranking-rules';
import { noStore } from '@/lib/no-store';

// ─── GET /api/series/top-by-decade ────────────────────────────────────────────
// Top N TV series whose `first_air_date` falls in the requested decade, by rating
// or, with `sort=votes`, by the number of votes. Read-only: no MediaItem or
// UserMedia rows are created. Library status is layered on with one batched DB
// lookup.
//
// The top by rating comes from the TopMovieRanking snapshot table; for TV rows
// `year` stores the decade start year (1980 ↦ "1980s"), see the schema comment. It
// is built upfront by `scripts/backfill-tv-rankings.ts`, so a miss for a valid
// decade is a backfill gap and returns 404 with a clear message. The top by votes
// comes from MediaItem. TMDb is never asked.

// Allowlist mirrors /api/movies/top-by-year (10 = poster grid, 30 = list).
const ALLOWED_LIMITS = new Set<number>([10, 30, 100]);
const DEFAULT_LIMIT  = 10;

export const GET = noStore(async function GET(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const decadeRaw = searchParams.get('decade');

  if (!decadeRaw || !/^\d{4}$/.test(decadeRaw)) {
    return NextResponse.json(
      { error: 'Invalid decade - expected 4-digit start year (e.g., 1990)' },
      { status: 400 },
    );
  }
  const decade = parseInt(decadeRaw, 10);
  if (!isDecade(decade)) {
    return NextResponse.json(
      {
        error: `Decade out of range - supported: ${SUPPORTED_DECADES.join(', ')}`,
      },
      { status: 400 },
    );
  }

  const sort = searchParams.get('sort') ?? 'rating';
  if (!isSortOf('tv', sort)) {
    return NextResponse.json({ error: INVALID_SORT.tv }, { status: 400 });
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

  let snapshot;
  try {
    snapshot = await getTopMoviesByYear({
      year:      decade,
      mediaType: 'tv',
      sort,
      limit,
    });
  } catch (err) {
    logError('[series/top-by-decade] snapshot read failed', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }

  if (snapshot == null) {
    // Backfill gap, not a user error: clients should treat 404 as "nothing to
    // show for this decade" rather than a hard failure.
    return NextResponse.json(
      {
        error: `No TV snapshot available for ${decade}s - run backfill:tv-rankings`,
      },
      { status: 404 },
    );
  }

  try {
    const tmdbIds = snapshot.map((s) => s.tmdbId);
    const libraryStatus = await getLibraryStatusByTmdbIds(
      userId,
      tmdbIds,
      'tv',
    );

    const items: TopMovieItem[] = snapshot.map((entry) =>
      toTopMovieItem(entry, 'tv', sort, libraryStatus),
    );

    return NextResponse.json({
      decade,
      sort,
      items,
    });
  } catch (err) {
    logError('[series/top-by-decade] response build failed', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
});
