import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { getBackdropsForMediaItem, isTitleHidden, type MediaTypeKey } from '@/lib/media-item-service';
import { tmdbActionLimit, tmdbReadLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

// ─── GET /api/media/[mediaType]/[tmdbId]/backdrops ────────────────────────────
// A title's backdrops without a language, for leafing through them behind the
// details pane on /nest and /wishlist. DB-first like the posters route:
// MediaItem.backdropsJson, filled from TMDb `/images` on the first leaf (with
// the fingerprints the client hides re-uploads by), refreshed past a 150-day
// TTL - see getBackdropsForMediaItem in lib/media-item-service.ts.
//
// Answer: `{ backdrops: SlimPoster[] }` in TMDb's vote order. Cache headers as
// for posters: the browser keeps the answer for a day on top of the DB cache, but
// not a list past its 150 days.
// 404 for an adult title, with a row or without one (`isTitleHidden`).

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
    if (await isTitleHidden(tmdbId, mediaType as MediaTypeKey, tmdbActionLimit(userId))) {
      return NextResponse.json({ error: 'Title is not available' }, { status: 404 });
    }
    const { images, outOfDate } = await getBackdropsForMediaItem(tmdbId, mediaType as MediaTypeKey, tmdbReadLimit(userId));
    return NextResponse.json({ backdrops: images }, {
      headers: {
        'Cache-Control': outOfDate ? 'no-store' : 'private, max-age=86400, must-revalidate',
      },
    });
  } catch (err) {
    if (err instanceof TmdbRequestRefusedError) return err.response;
    logError('[backdrops] failed', err);
    return NextResponse.json({ error: 'Failed to fetch backdrops' }, { status: 502 });
  }
}
