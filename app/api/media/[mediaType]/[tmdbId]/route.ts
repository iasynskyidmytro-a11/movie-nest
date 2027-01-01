import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { AdultTitleError } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import {
  getOrCreateMediaItem,
  formatMediaItem,
  fetchPeopleForMedia,
  type MediaTypeKey,
} from '@/lib/media-item-service';
import { TmdbHttpError } from '@/lib/tmdb';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

interface Params {
  params: Promise<{ mediaType: string; tmdbId: string }>;
}

// ─── GET /api/media/[mediaType]/[tmdbId] ──────────────────────────────────────
// Read/preview endpoint: returns a MovieFromSearch-compatible payload for any
// (mediaType, tmdbId) without ever creating a UserMedia row. Backed by
// getOrCreateMediaItem, so the catalog row gets cached on first preview. 404 for
// a title that TMDb does not know, and for an adult one (lib/adult-content.ts).
export async function GET(_req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) {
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
    const mediaItem = await getOrCreateMediaItem(tmdbId, mediaType as MediaTypeKey, tmdbActionLimit(userId));
    const people = await fetchPeopleForMedia(mediaItem.tmdbId, mediaItem.mediaType);
    return NextResponse.json(formatMediaItem(mediaItem, people));
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    if (error instanceof AdultTitleError) {
      return NextResponse.json({ error: 'Title is not available' }, { status: 404 });
    }
    // TMDb helpers throw `TmdbHttpError` with `.status`. Map the 404 case
    // explicitly so the client can distinguish "no such title" from a
    // generic upstream failure.
    if (error instanceof TmdbHttpError && error.status === 404) {
      return NextResponse.json(
        { error: `${mediaType} ${tmdbId} not found on TMDb` },
        { status: 404 },
      );
    }
    logError(`Failed to load media ${mediaType}/${tmdbId}`, error, 'Failed to load media');
    return NextResponse.json(
      { error: 'Failed to load media' },
      { status: 502 },
    );
  }
}
