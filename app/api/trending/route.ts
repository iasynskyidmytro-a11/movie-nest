import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { getCachedTrending } from '@/lib/trending-cache';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

// ─── GET /api/trending ────────────────────────────────────────────────────────
// Server-side proxy for TMDB's `/trending/all/week`: keeps the TMDB token off
// the client and returns a slim movie/TV-only shape (persons dropped) that
// MovieCard renders via MovieFromSearch. The client caches it in localStorage
// and re-fetches only on Update (at most once per 12h).
//
// lib/trending-cache.ts keeps the items for 6h (TMDB updates the list daily)
// and lets a burst of requests at TTL expiry share one TMDB call. `fetchedAt`
// is set on every response, hit or miss, so each client's cooldown counts
// from its own click.
//
// Response: { fetchedAt: number, items: TrendingItem[] }

export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const items = await getCachedTrending(tmdbActionLimit(userId));
    return NextResponse.json({ fetchedAt: Date.now(), items });
  } catch (err) {
    if (err instanceof TmdbRequestRefusedError) return err.response;
    logError('[trending] failed', err);
    return NextResponse.json({ error: 'Failed to fetch trending' }, { status: 502 });
  }
}
