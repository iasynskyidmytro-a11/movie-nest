import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { limitRefusal } from '@/lib/rate-limit';
import {
  getRecommendationsForMediaItem,
  getLibraryStatusByTmdbIds,
  type LibraryStatus,
  type MediaTypeKey,
} from '@/lib/media-item-service';
import { buildLibraryId } from '@/lib/library-id';
import { TmdbHttpError } from '@/lib/tmdb';
import type {
  RecommendationItem,
  RecommendationsPayload,
} from '@/types/recommendations';
import { noStore } from '@/lib/no-store';

interface Params {
  params: Promise<{ mediaType: string; tmdbId: string }>;
}

// ─── GET /api/media/[mediaType]/[tmdbId]/recommendations ──────────────────────
// TMDb's "more like this" list for one title, with the caller's library status
// overlaid per item; backs the `recommendations` deep-dive entry. Catalog data
// comes from getRecommendationsForMediaItem (MediaItem cache, 30-day TTL); this
// route owns the HTTP shape, the overlay and abuse protection.
//
// The rate limit is required: tmdbId is a free path parameter, so a signed-in
// caller could walk ids and turn every cache miss into a TMDb request. The
// p-limit semaphore in lib/tmdb.ts caps concurrency, not volume. Keyed on user
// id, not IP: the route is authenticated and IPs are shared behind proxies.
//
// No `isSameOrigin`: that guard is for state-changing routes, and no GET route
// carries it. proxy.ts refuses signed-out access; the session check below is
// the second layer.
const RATE_LIMIT_MAX       = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;

const EMPTY_LIBRARY_STATUS: RecommendationItem['libraryStatus'] = {
  mediaItemId: null,
  userMediaId: null,
  inLibrary:   false,
  inWatchList: false,
  inWishList:  false,
};

export const GET = noStore(async function GET(_req: Request, { params }: Params) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  // 429 when the limit refuses; 503 when it could not be checked.
  const refusal = await limitRefusal(
    { scope: 'recommendations', id: session.user.id },
    RATE_LIMIT_MAX,
    RATE_LIMIT_WINDOW_MS,
  );
  if (refusal) return refusal;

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
    const [recommendations, source] = await Promise.all([
      getRecommendationsForMediaItem(tmdbId, mediaType as MediaTypeKey),
      // Heading fallback only. The push site normally supplies the title, so a
      // missing catalog row (recommendations opened for a title we've never
      // ingested) degrades to an empty string rather than failing the request.
      prisma.mediaItem.findUnique({
        where:  { tmdbId_mediaType: { tmdbId, mediaType } },
        select: { title: true },
      }),
    ]);

    const items = await attachLibraryStatus(recommendations, session.user.id);

    const response: RecommendationsPayload = {
      sourceTmdbId:    tmdbId,
      sourceMediaType: mediaType,
      sourceTitle:     source?.title ?? '',
      items,
    };
    return NextResponse.json(response);
  } catch (error) {
    // TMDb helpers throw `TmdbHttpError` with `.status`. 404 means the SOURCE
    // title is gone upstream — distinct from a generic upstream failure, and
    // the client renders a different message for it.
    if (error instanceof TmdbHttpError && error.status === 404) {
      return NextResponse.json(
        { error: `${mediaType} ${tmdbId} not found on TMDb` },
        { status: 404 },
      );
    }
    console.error(
      `Failed to load recommendations for ${mediaType}/${tmdbId}:`,
      error,
    );
    return NextResponse.json(
      { error: 'Failed to load recommendations' },
      { status: 502 },
    );
  }
});

// Per-user overlay: per media type in the list, two batched reads on existing
// indexes - the caller's UserMedia rows and a soft-delete probe (items whose
// MediaItem has `tmdbDeletedAt` are dropped, see DATABASE.md, "Soft-delete").
//
// Every lookup is keyed with buildLibraryId: TMDb's movie and tv id spaces
// overlap (87108 is both a movie and a series), so a plain tmdbId match could
// give a movie's status to a show. Each item's own `media_type` decides.
//
// Items with no MediaItem row keep EMPTY_LIBRARY_STATUS - the "add me" case
// the grid exists for. `mediaItemId` is always null: the card needs only
// `userMediaId`, and the title is created on click via getOrCreateMediaItem.
async function attachLibraryStatus(
  recommendations: Awaited<ReturnType<typeof getRecommendationsForMediaItem>>,
  userId: string,
): Promise<RecommendationItem[]> {
  if (recommendations.length === 0) return [];

  const idsByMediaType = new Map<MediaTypeKey, number[]>();
  for (const r of recommendations) {
    const bucket = idsByMediaType.get(r.mediaType);
    if (bucket) {
      if (!bucket.includes(r.tmdbId)) bucket.push(r.tmdbId);
    } else {
      idsByMediaType.set(r.mediaType, [r.tmdbId]);
    }
  }

  const statusByLibraryId = new Map<string, LibraryStatus>();
  const deletedLibraryIds = new Set<string>();

  await Promise.all(
    Array.from(idsByMediaType.entries()).map(async ([mediaType, tmdbIds]) => {
      const [statusByTmdbId, deletedRows] = await Promise.all([
        getLibraryStatusByTmdbIds(userId, tmdbIds, mediaType),
        prisma.mediaItem.findMany({
          where:  { mediaType, tmdbId: { in: tmdbIds }, tmdbDeletedAt: { not: null } },
          select: { tmdbId: true },
        }),
      ]);
      statusByTmdbId.forEach((status, tmdbId) => {
        statusByLibraryId.set(buildLibraryId(tmdbId, mediaType), status);
      });
      for (const row of deletedRows) {
        deletedLibraryIds.add(buildLibraryId(row.tmdbId, mediaType));
      }
    }),
  );

  return recommendations
    .filter((r) => !deletedLibraryIds.has(buildLibraryId(r.tmdbId, r.mediaType)))
    .map((r) => {
      const status = statusByLibraryId.get(buildLibraryId(r.tmdbId, r.mediaType));
      if (!status) return { ...r, libraryStatus: EMPTY_LIBRARY_STATUS };
      return {
        ...r,
        libraryStatus: {
          mediaItemId: null,
          userMediaId: status.userMediaId,
          inLibrary:   !status.inWishList,
          inWatchList: status.inWatchList,
          inWishList:  status.inWishList,
        },
      };
    });
}
