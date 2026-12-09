import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getCollectionWithRefresh } from '@/lib/movie-collection-service';
import type { SlimPoster } from '@/lib/media-item-service';

// ─── GET /api/collections/[id]/posters ────────────────────────────────────────
// DB-first poster picker for /franchises, like
// /api/media/[mediaType]/[tmdbId]/posters but read from
// MovieCollection.postersJson (see lib/movie-collection-service.ts).
//
// States of the cache row:
//   * postersJson non-empty -> returned as-is.
//   * postersJson = []      -> TMDb has no alternatives; no refresh (it would
//     run on every open). One entry is synthesized from posterPath, so the
//     user sees the current poster and can Reset instead of an empty grid.
//   * postersJson IS NULL   -> never hydrated: force-refresh once, then as above.
//   * no row / soft-deleted -> 404.
//
// Cache headers match the movie/series picker; `private` because behind auth.

const POSTERS_CACHE_HEADER = 'private, max-age=86400, must-revalidate';

type Params = { params: Promise<{ id: string }> };

// One-item list from the cached posterPath, so the picker always has the
// current poster. iso639_1=null puts it under the Textless chip, which is
// selected by default when no language candidates exist.
function synthesizeFallback(posterPath: string | null): SlimPoster[] {
  if (!posterPath) return [];
  return [{
    filePath:    posterPath,
    iso639_1:    null,
    width:       null,
    height:      null,
    voteAverage: null,
    voteCount:   null,
  }];
}

// Decide the response posters list — preserves a non-empty cached list,
// otherwise falls back to the synthesized single entry. Centralized so
// both the cache-hit and the lazy-refresh branches use identical logic.
function resolvePosters(
  cached: SlimPoster[] | null | undefined,
  posterPath: string | null,
): SlimPoster[] {
  if (cached && cached.length > 0) return cached;
  return synthesizeFallback(posterPath);
}

export async function GET(_request: Request, { params }: Params) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { id: idStr } = await params;
  const id = Number.parseInt(idStr, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid collection id' }, { status: 400 });
  }

  try {
    const existing = await prisma.movieCollection.findUnique({
      where:  { id },
      select: { postersJson: true, posterPath: true, tmdbDeletedAt: true },
    });

    if (!existing || existing.tmdbDeletedAt) {
      return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
    }

    if (existing.postersJson !== null) {
      // Loaded — return cached if non-empty, else synthesize fallback
      // from posterPath. `[]` (TMDb genuinely had no alternatives) does
      // NOT trigger a refresh; that would loop on every open.
      const cached = existing.postersJson as unknown as SlimPoster[];
      return NextResponse.json(
        { posters: resolvePosters(cached, existing.posterPath) },
        { headers: { 'Cache-Control': POSTERS_CACHE_HEADER } },
      );
    }

    // postersJson IS NULL: never hydrated. `forceRefresh: true` is required:
    // without it getCollectionWithRefresh answers `cached_fresh` while
    // `syncedAt` is within the 30-day TTL and returns the same NULL row, so
    // the response would fall back to the synthesized entry even when TMDb
    // has alternatives. One forced refetch hydrates postersJson for good.
    const result = await getCollectionWithRefresh(id, { forceRefresh: true });
    if (result.kind !== 'live') {
      // not_found or soft_deleted — both collapse to 404 here.
      return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
    }
    const cached = result.row.postersJson as unknown as SlimPoster[] | null;
    return NextResponse.json(
      { posters: resolvePosters(cached, result.row.posterPath) },
      { headers: { 'Cache-Control': POSTERS_CACHE_HEADER } },
    );
  } catch (err) {
    console.error('[collections/posters] failed:', err);
    return NextResponse.json({ error: 'Failed to fetch posters' }, { status: 502 });
  }
}
