import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getBackdropsForMediaItem, type MediaTypeKey } from '@/lib/media-item-service';

// ─── GET /api/media/[mediaType]/[tmdbId]/backdrops ────────────────────────────
// A title's backdrops without a language, for leafing through them behind the
// details pane on /nest and /wishlist. DB-first like the posters route:
// MediaItem.backdropsJson, filled from TMDb `/images` on the first leaf (with
// the fingerprints the client hides re-uploads by), refreshed past a 150-day
// TTL - see getBackdropsForMediaItem in lib/media-item-service.ts.
//
// Answer: `{ backdrops: SlimPoster[] }` in TMDb's vote order. Cache headers as
// for posters: the browser keeps the answer for a day on top of the DB cache.

const ALLOWED_TYPES = new Set<MediaTypeKey>(['movie', 'tv']);

type Params = { params: Promise<{ mediaType: string; tmdbId: string }> };

export async function GET(_request: Request, { params }: Params) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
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
    const backdrops = await getBackdropsForMediaItem(tmdbId, mediaType as MediaTypeKey);
    return NextResponse.json({ backdrops }, {
      headers: {
        'Cache-Control': 'private, max-age=86400, must-revalidate',
      },
    });
  } catch (err) {
    console.error('[backdrops] failed:', err);
    return NextResponse.json({ error: 'Failed to fetch backdrops' }, { status: 502 });
  }
}
