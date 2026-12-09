import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getPostersForMediaItem, type MediaTypeKey } from '@/lib/media-item-service';

// ─── GET /api/media/[mediaType]/[tmdbId]/posters ──────────────────────────────
// DB-first poster picker for /nest and /wishlist. A hit on
// MediaItem.postersJson makes no TMDb call; on a miss the helper fetches
// `/{movie|tv}/{id}/images`, slims it to the picker shape and writes it back
// when a MediaItem row exists (contract: getPostersForMediaItem in
// lib/media-item-service.ts).
//
// No TTL on read: stale posters are acceptable, and refreshMediaItem
// overwrites postersJson when a title is refreshed. So one TMDb call per
// title, not one per first open per Next process.
//
// Each poster carries a fingerprint (hash, rgb), computed on the title's first
// open (a second or two for hundreds of posters); the picker hides re-uploads
// by it (lib/poster-fingerprint.ts, lib/poster-dedupe.ts).
//
// Cache headers: the browser cache absorbs repeat opens for a day on top of
// the DB cache; `private` because the route sits behind auth.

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
    const posters = await getPostersForMediaItem(tmdbId, mediaType as MediaTypeKey);
    return NextResponse.json({ posters }, {
      headers: {
        'Cache-Control': 'private, max-age=86400, must-revalidate',
      },
    });
  } catch (err) {
    console.error('[posters] failed:', err);
    return NextResponse.json({ error: 'Failed to fetch posters' }, { status: 502 });
  }
}
