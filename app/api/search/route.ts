import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { searchWithFallback } from '@/lib/media-search';

// GET /api/search?query=...&year=...
//
// DB-first lookup against the local MediaItem catalog (pg_trgm/unaccent
// fuzzy index). Falls back to TMDB only when local hits are too few - see
// lib/media-search.ts for thresholds and dedup logic.
//
// Response: { source: 'db' | 'mixed' | 'tmdb', results: MediaSearchHit[] }
// `source` is informational, e.g. for a "Showing cached results" hint.
export async function GET(request: Request) {
  // The route checks the session itself, like every other protected route.
  // The middleware only decodes the cookie: it cannot turn away the session
  // of a deleted account, and a route with no check of its own is exposed
  // by any flaw that lets a request skip the middleware.
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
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

    const result = await searchWithFallback({ query, year });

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
    console.error('Search failed:', error);
    return NextResponse.json(
      { error: 'Failed to search movies' },
      { status: 500 },
    );
  }
}
