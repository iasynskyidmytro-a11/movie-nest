import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getCachedTrending } from '@/lib/trending-cache';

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
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const items = await getCachedTrending();
    return NextResponse.json({ fetchedAt: Date.now(), items });
  } catch (err) {
    console.error('[trending] failed:', err);
    return NextResponse.json({ error: 'Failed to fetch trending' }, { status: 502 });
  }
}
