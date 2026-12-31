import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { searchWithFallback } from '@/lib/media-search';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

// GET /api/search?query=...&year=...
//
// DB-first lookup against the local MediaItem catalog (pg_trgm/unaccent
// fuzzy index). Falls back to TMDB only when local hits are too few - see
// lib/media-search.ts for thresholds and dedup logic.
//
// Response: { source: 'db' | 'mixed' | 'tmdb', results: MediaSearchHit[], incomplete?: true }
// `source` is informational, e.g. for a "Showing cached results" hint.
// `incomplete`: TMDb failed and these are the local hits alone. Without a local
// hit such a search is a 502, because an empty list would say that no title was
// found. Neither is kept by the browser: the next search asks again.
export async function GET(request: Request) {
  // The route checks the session itself, like every other protected route.
  // The middleware only decodes the cookie: it cannot turn away the session
  // of a deleted account, and a route with no check of its own is exposed
  // by any flaw that lets a request skip the middleware.
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const query = (searchParams.get('query') ?? '').trim();
    const yearParam = searchParams.get('year');

    if (!query) {
      return NextResponse.json(
        { error: 'Query parameter is required' },
        { status: 400 },
      );
    }

    // Only a valid 4-digit year is forwarded. Anything else is dropped
    // silently (no year filter) rather than returned as 400.
    const year = yearParam && /^\d{4}$/.test(yearParam) ? parseInt(yearParam, 10) : null;

    const result = await searchWithFallback({ query, year, beforeTmdb: tmdbActionLimit(userId) });
    if (result.incomplete) {
      return result.results.length > 0
        ? NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
        : NextResponse.json({ error: 'TMDb is unavailable right now. Please try again later.' }, { status: 502 });
    }

    // Short browser cache: a double-click on Search or back/forward within
    // 30s is served from disk. `private` keeps it out of shared caches (CDN /
    // proxies), since the route is session-scoped. `must-revalidate` makes the
    // browser re-check after expiry instead of silently extending the lifetime.
    return NextResponse.json(result, {
      headers: {
        'Cache-Control': 'private, max-age=30, must-revalidate',
      },
    });
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    logError('Search failed', error);
    return NextResponse.json(
      { error: 'Failed to search movies' },
      { status: 500 },
    );
  }
}
