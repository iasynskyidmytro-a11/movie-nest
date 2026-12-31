import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { getPostersForMediaItem, isTitleHidden, type MediaTypeKey } from '@/lib/media-item-service';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

// ─── GET /api/media/[mediaType]/[tmdbId]/posters ──────────────────────────────
// DB-first poster picker for /nest and /wishlist. A hit on
// MediaItem.postersJson makes no TMDb call; on a miss the helper fetches
// `/{movie|tv}/{id}/images`, slims it to the picker shape and writes it back
// when a MediaItem row exists (contract: getPostersForMediaItem in
// lib/media-item-service.ts).
//
// A stored list is served for 150 days without a TMDb call, so a title costs one
// call in that time, not one per first open per Next process. After that it is
// served only while TMDb gives no usable answer.
//
// Each poster carries a fingerprint (hash, rgb), computed on the title's first
// open (a second or two for hundreds of posters); the picker hides re-uploads
// by it (lib/poster-fingerprint.ts, lib/poster-dedupe.ts).
//
// 404 for an adult title, with a row or without one (`isTitleHidden`).
//
// Cache headers: the browser cache absorbs repeat opens for a day on top of
// the DB cache; `private` because the route sits behind auth. A list past its
// 150 days is not kept, or it would outlive the failure of TMDb by a day.

const ALLOWED_TYPES = new Set<MediaTypeKey>(['movie', 'tv']);

type Params = { params: Promise<{ mediaType: string; tmdbId: string }> };

export async function GET(_request: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { mediaType, tmdbId: tmdbIdRaw } = await params;
  if (!ALLOWED_TYPES.has(mediaType as MediaTypeKey)) {
    return NextResponse.json({ error: 'Invalid mediaType' }, { status: 400 });
  }
  const tmdbId = Number.parseInt(tmdbIdRaw, 10);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    return NextResponse.json({ error: 'Invalid tmdbId' }, { status: 400 });
  }

  try {
    const beforeTmdb = tmdbActionLimit(userId);
    if (await isTitleHidden(tmdbId, mediaType as MediaTypeKey, beforeTmdb)) {
      return NextResponse.json({ error: 'Title is not available' }, { status: 404 });
    }
    const { images, outOfDate } = await getPostersForMediaItem(tmdbId, mediaType as MediaTypeKey, beforeTmdb);
    return NextResponse.json({ posters: images }, {
      headers: {
        'Cache-Control': outOfDate ? 'no-store' : 'private, max-age=86400, must-revalidate',
      },
    });
  } catch (err) {
    if (err instanceof TmdbRequestRefusedError) return err.response;
    logError('[posters] failed', err);
    return NextResponse.json({ error: 'Failed to fetch posters' }, { status: 502 });
  }
}
