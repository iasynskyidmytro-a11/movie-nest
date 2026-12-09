import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import {
  getOrCreateMediaItem,
  formatMediaItem,
  fetchPeopleForMedia,
  type MediaTypeKey,
} from '@/lib/media-item-service';
import { TmdbHttpError } from '@/lib/tmdb';

interface Params {
  params: Promise<{ mediaType: string; tmdbId: string }>;
}

// ─── GET /api/media/[mediaType]/[tmdbId] ──────────────────────────────────────
// Read/preview endpoint: returns a MovieFromSearch-compatible payload for any
// (mediaType, tmdbId) without ever creating a UserMedia row. Backed by
// getOrCreateMediaItem, so the catalog row gets cached on first preview.
export async function GET(_req: Request, { params }: Params) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { mediaType, tmdbId: tmdbIdStr } = await params;

  if (mediaType !== 'movie' && mediaType !== 'tv') {
    return NextResponse.json(
      { error: 'Invalid mediaType - expected "movie" or "tv"' },
      { status: 400 },
    );
  }

  const tmdbId = parseInt(tmdbIdStr, 10);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return NextResponse.json(
      { error: 'Invalid tmdbId - expected positive integer' },
      { status: 400 },
    );
  }

  try {
    const mediaItem = await getOrCreateMediaItem(tmdbId, mediaType as MediaTypeKey);
    const people = await fetchPeopleForMedia(mediaItem.tmdbId, mediaItem.mediaType);
    return NextResponse.json(formatMediaItem(mediaItem, people));
  } catch (error) {
    // TMDb helpers throw `TmdbHttpError` with `.status`. Map the 404 case
    // explicitly so the client can distinguish "no such title" from a
    // generic upstream failure.
    if (error instanceof TmdbHttpError && error.status === 404) {
      return NextResponse.json(
        { error: `${mediaType} ${tmdbId} not found on TMDb` },
        { status: 404 },
      );
    }
    console.error(`Failed to load media ${mediaType}/${tmdbId}:`, error);
    return NextResponse.json(
      { error: 'Failed to load media' },
      { status: 502 },
    );
  }
}
