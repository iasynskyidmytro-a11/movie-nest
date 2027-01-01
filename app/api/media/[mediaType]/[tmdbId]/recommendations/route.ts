import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { ADULT_OR_DELETED } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { countCacheRead } from '@/lib/monitoring';
import { prisma } from '@/lib/prisma';
import { limitRefusal } from '@/lib/rate-limit';
import {
  getRecommendationsForMediaItem,
  getLibraryStatusByTmdbIds,
  isTitleHidden,
  type LibraryStatus,
  type MediaTypeKey,
} from '@/lib/media-item-service';
import { buildLibraryId } from '@/lib/library-id';
import { TmdbHttpError } from '@/lib/tmdb';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';
import type {
  RecommendationItem,
  RecommendationsPayload,
  SlimRecommendation,
} from '@/types/recommendations';
import { noStore } from '@/lib/no-store';

interface Params {
  params: Promise<{ mediaType: string; tmdbId: string }>;
}

// ─── GET /api/media/[mediaType]/[tmdbId]/recommendations ──────────────────────
// TMDb's "more like this" list for one title, with the caller's library status
// overlaid per item; backs the `recommendations` deep-dive entry. Catalog data
// comes from getRecommendationsForMediaItem (MediaItem cache, 30-day TTL); this
// route owns the HTTP shape, the overlay and abuse protection. 404 for an adult
// title, with a row or without one (`isTitleHidden`).
//
// The rate limit is required: tmdbId is a free path parameter, so a signed-in
// caller could walk ids and turn every cache miss into a TMDb request. The
// p-limit semaphore in lib/tmdb.ts caps concurrency, not volume. Keyed on user
// id, not IP: the route is authenticated and IPs are shared behind proxies.
// For a title without a row `isTitleHidden` asks TMDb once more, and that takes a
// place in the shared limit of lib/tmdb-request-limit.ts.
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
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  // 429 when the limit refuses; 503 when it could not be checked.
  const refusal = await limitRefusal(
    { scope: 'recommendations', id: userId },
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
    if (await isTitleHidden(tmdbId, mediaType as MediaTypeKey, tmdbActionLimit(userId))) {
      return NextResponse.json({ error: 'Title is not available' }, { status: 404 });
    }
    const [{ recommendations, outOfDate }, source] = await Promise.all([
      getRecommendationsForMediaItem(tmdbId, mediaType as MediaTypeKey),
      // Heading fallback only. The push site normally supplies the title, so a
      // missing catalog row (recommendations opened for a title we've never
      // ingested) degrades to an empty string rather than failing the request.
      prisma.mediaItem.findUnique({
        where:  { tmdbId_mediaType: { tmdbId, mediaType } },
        select: { title: true },
      }),
    ]);

    const items = await attachLibraryStatus(recommendations, userId);

    const response: RecommendationsPayload = {
      sourceTmdbId:    tmdbId,
      sourceMediaType: mediaType,
      sourceTitle:     source?.title ?? '',
      items,
    };
    if (outOfDate) countCacheRead('recommendations', 'old_served');
    return NextResponse.json(response);
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    // TMDb helpers throw `TmdbHttpError` with `.status`. 404 means the SOURCE
    // title is gone upstream — distinct from a generic upstream failure, and
    // the client renders a different message for it.
    if (error instanceof TmdbHttpError && error.status === 404) {
      return NextResponse.json(
        { error: `${mediaType} ${tmdbId} not found on TMDb` },
        { status: 404 },
      );
    }
    logError(`Failed to load recommendations for ${mediaType}/${tmdbId}`, error, 'Failed to load recommendations');
    return NextResponse.json(
      { error: 'Failed to load recommendations' },
      { status: 502 },
    );
  }
});

// Per-user overlay: per media type in the list, two batched reads on existing
// indexes - the caller's UserMedia rows, and the items that the catalogue hides
// (deleted in TMDb or adult, see DATABASE.md, "Soft-delete" and "Adult content").
//
// Every lookup is keyed with buildLibraryId: TMDb's movie and tv id spaces
// overlap (87108 is both a movie and a series), so a plain tmdbId match could
// give a movie's status to a show. Each item's own `media_type` decides.
//
// Items with no MediaItem row keep EMPTY_LIBRARY_STATUS - the "add me" case
// the grid exists for. `mediaItemId` is always null: the card needs only
// `userMediaId`, and the title is created on click via getOrCreateMediaItem.
async function attachLibraryStatus(
  recommendations: SlimRecommendation[],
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
  const hiddenLibraryIds = new Set<string>();

  await Promise.all(
    Array.from(idsByMediaType.entries()).map(async ([mediaType, tmdbIds]) => {
      const [statusByTmdbId, hiddenRows] = await Promise.all([
        getLibraryStatusByTmdbIds(userId, tmdbIds, mediaType),
        prisma.mediaItem.findMany({
          where:  { mediaType, tmdbId: { in: tmdbIds }, ...ADULT_OR_DELETED },
          select: { tmdbId: true },
        }),
      ]);
      statusByTmdbId.forEach((status, tmdbId) => {
        statusByLibraryId.set(buildLibraryId(tmdbId, mediaType), status);
      });
      for (const row of hiddenRows) {
        hiddenLibraryIds.add(buildLibraryId(row.tmdbId, mediaType));
      }
    }),
  );

  return recommendations
    .filter((r) => !hiddenLibraryIds.has(buildLibraryId(r.tmdbId, r.mediaType)))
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
