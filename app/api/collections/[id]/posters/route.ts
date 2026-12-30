import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getCollectionWithRefresh, hasVisiblePart } from '@/lib/movie-collection-service';
import type { SlimPoster } from '@/lib/slim-posters';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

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
//   * postersJson IS NULL   -> never read: TMDb is asked. Its list is stored and
//     returned as above; when the answer cannot be read, 502, and the next open
//     asks again.
//   * no row / soft-deleted -> 404, and so is a franchise without a visible part
//     (lib/adult-content.ts), whatever list it holds.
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

function resolvePosters(
  cached: SlimPoster[] | null | undefined,
  posterPath: string | null,
): SlimPoster[] {
  if (cached && cached.length > 0) return cached;
  return synthesizeFallback(posterPath);
}

export async function GET(_request: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) {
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
      select: { postersJson: true, posterPath: true, partsJson: true, tmdbDeletedAt: true },
    });

    if (!existing || existing.tmdbDeletedAt) {
      return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
    }

    if (existing.postersJson !== null) {
      if (!(await hasVisiblePart(existing))) {
        return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
      }
      // Also for `[]`: TMDb has no alternatives, and a refresh would run on
      // every open.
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
    // has alternatives. An answer that can be read hydrates postersJson for good.
    const result = await getCollectionWithRefresh(id, { forceRefresh: true, beforeTmdb: tmdbActionLimit(userId) });
    if (result.kind !== 'live' || !(await hasVisiblePart(result.row))) {
      // not_found, soft_deleted or nothing to show — all collapse to 404 here.
      return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
    }
    if (result.row.postersJson === null) {
      // TMDb's answer could not be read, so the list is still not known. The
      // synthesized entry would pass for it, in the browser for a day.
      return NextResponse.json({ error: 'Failed to fetch posters' }, { status: 502 });
    }
    const cached = result.row.postersJson as unknown as SlimPoster[];
    return NextResponse.json(
      { posters: resolvePosters(cached, result.row.posterPath) },
      { headers: { 'Cache-Control': POSTERS_CACHE_HEADER } },
    );
  } catch (err) {
    if (err instanceof TmdbRequestRefusedError) return err.response;
    logError('[collections/posters] failed', err);
    return NextResponse.json({ error: 'Failed to fetch posters' }, { status: 502 });
  }
}
