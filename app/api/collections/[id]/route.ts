import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { isHiddenPart } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { countCacheRead } from '@/lib/monitoring';
import { prisma } from '@/lib/prisma';
import {
  getCollectionWithRefresh,
  getReleasedCollectionParts,
  getUpcomingCollectionParts,
  type MovieCollectionPart,
} from '@/lib/movie-collection-service';
import { noStore } from '@/lib/no-store';
import { tmdbReadLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

interface Params {
  params: Promise<{ id: string }>;
}

type LibraryStatus = {
  mediaItemId: string | null;
  userMediaId: string | null;
  inLibrary: boolean;
  inWatchList: boolean;
  inWishList: boolean;
};

const EMPTY_LIBRARY_STATUS: LibraryStatus = {
  mediaItemId: null,
  userMediaId: null,
  inLibrary: false,
  inWatchList: false,
  inWishList: false,
};

// `libraryStatus` is computed per request from the caller's UserMedia; it is
// user-scoped, so it is never persisted on the shared cache row.
type PartWithStatus = MovieCollectionPart & { libraryStatus: LibraryStatus };

type CollectionResponse = {
  id: number;
  name: string;
  overview: string | null;
  posterPath: string | null;
  backdropPath: string | null;
  parts: PartWithStatus[];
  // Not released yet (future or no release date), same shape. Additive:
  // read only by the /franchises pane ("Coming"); every caller that
  // counts or lists `parts` keeps getting released films only.
  upcomingParts: PartWithStatus[];
};

// Cache lookup, TTL, TMDb fetch and persistence live in
// getCollectionWithRefresh (lib/movie-collection-service.ts); this route owns
// only the HTTP shape and the per-user library-status overlay.

// Library-status overlay in two bulk queries (MediaItem + UserMedia), like
// attachLibraryStatus in app/api/people/[id]/route.ts but simpler: every
// part is a movie, so one tmdbId set with `mediaType = 'movie'` suffices.
// Parts whose MediaItem is soft-deleted or adult are dropped (DATABASE.md,
// "Soft-delete" and "Adult content"); parts never imported keep
// EMPTY_LIBRARY_STATUS - the "add me" case of the modal.
async function attachLibraryStatus(
  parts: MovieCollectionPart[],
  userId: string,
): Promise<PartWithStatus[]> {
  if (parts.length === 0) return [];

  const tmdbIds = Array.from(new Set(parts.map((p) => p.tmdbId)));

  const mediaItems = await prisma.mediaItem.findMany({
    where:  { mediaType: 'movie', tmdbId: { in: tmdbIds } },
    select: { id: true, tmdbId: true, tmdbDeletedAt: true, adult: true },
  });

  const mediaItemByTmdbId = new Map<number, { id: string }>();
  const hiddenTmdbIds     = new Set<number>();
  for (const m of mediaItems) {
    if (isHiddenPart(m)) {
      hiddenTmdbIds.add(m.tmdbId);
      continue;
    }
    mediaItemByTmdbId.set(m.tmdbId, { id: m.id });
  }

  const userMediaByMediaId = new Map<
    string,
    { id: string; inWatchList: boolean; inWishList: boolean }
  >();
  const visibleMediaItemIds = mediaItems
    .filter((m) => !isHiddenPart(m))
    .map((m) => m.id);
  if (visibleMediaItemIds.length > 0) {
    const userMedia = await prisma.userMedia.findMany({
      where:  { userId, mediaItemId: { in: visibleMediaItemIds } },
      select: { id: true, mediaItemId: true, inWatchList: true, inWishList: true },
    });
    for (const um of userMedia) userMediaByMediaId.set(um.mediaItemId, um);
  }

  return parts
    .filter((p) => !hiddenTmdbIds.has(p.tmdbId))
    .map((p) => {
      const mi = mediaItemByTmdbId.get(p.tmdbId);
      if (!mi) return { ...p, libraryStatus: EMPTY_LIBRARY_STATUS };
      const um  = userMediaByMediaId.get(mi.id);
      const has = !!um;
      return {
        ...p,
        libraryStatus: {
          mediaItemId: mi.id,
          userMediaId: um?.id ?? null,
          inLibrary:   has && !um.inWishList,
          inWatchList: !!um?.inWatchList,
          inWishList:  has && um.inWishList,
        },
      };
    });
}

export const GET = noStore(async function GET(_req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (Number.isNaN(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid collection id' }, { status: 400 });
  }

  // Default options: TTL refresh on stale, no diff-skip (an answer that is
  // not written leaves syncedAt old, and a stale row would be fetched on
  // every request), soft-deleted rows collapse to `not_found` (same 404
  // response).
  let result;
  try {
    result = await getCollectionWithRefresh(id, { beforeTmdb: tmdbReadLimit(userId) });
  } catch (err) {
    if (err instanceof TmdbRequestRefusedError) return err.response;
    logError(`Failed to fetch collection ${id}`, err, 'Failed to fetch a collection');
    return NextResponse.json(
      { error: 'Failed to fetch collection' },
      { status: 502 },
    );
  }

  if (result.kind === 'not_found') {
    return NextResponse.json(
      { error: `Collection ${id} not found on TMDb` },
      { status: 404 },
    );
  }

  // Hidden on purpose (`MovieCollection.hiddenReason`, e.g. a compilation,
  // not a series): answered like a missing one, so every caller treats it as
  // no franchise. The row stays live and keeps refreshing.
  if (result.row.hiddenReason) {
    return NextResponse.json(
      { error: `Collection ${id} is not available` },
      { status: 404 },
    );
  }

  // `parts` holds released films only (null / future / malformed release
  // dates dropped): callers decide by `parts.length >= 2` whether to show the
  // franchise. "Too few released parts" is a 200; 404 is for a collection that
  // is deleted upstream, never existed, is hidden, or has no visible part at
  // all. Films still to come ride along separately in `upcomingParts`.
  const cached = result.row;
  const storedParts = cached.partsJson as unknown as MovieCollectionPart[];
  const releasedParts = getReleasedCollectionParts(storedParts);
  const upcomingParts = getUpcomingCollectionParts(storedParts);

  // The library-status overlay and the per-user poster override are
  // independent reads, so they run in parallel. The override lookup is a
  // point query on the unique (userId, collectionId) index.
  const [partsWithStatus, override] = await Promise.all([
    // One overlay for both lists (two queries, not four); split below.
    attachLibraryStatus([...releasedParts, ...upcomingParts], userId),
    prisma.userMovieCollection.findUnique({
      where:  { userId_collectionId: { userId, collectionId: id } },
      select: { posterPathOverride: true },
    }),
  ]);

  if (partsWithStatus.length === 0) {
    return NextResponse.json(
      { error: `Collection ${id} is not available` },
      { status: 404 },
    );
  }

  // Effective poster: per-user override wins over the cached global
  // default. Same overlay semantic as the sidebar `combined` CTE in
  // listFranchisesForSidebar — keep the two in sync if one changes.
  const effectivePoster = override?.posterPathOverride ?? cached.posterPath;

  // A film is in one list only (a collection holds a title once), so the
  // released ids decide the split of the overlaid parts.
  const releasedIds = new Set(releasedParts.map((p) => p.tmdbId));

  const response: CollectionResponse = {
    id:           cached.id,
    name:         cached.name,
    overview:     cached.overview,
    posterPath:   effectivePoster,
    backdropPath: cached.backdropPath,
    parts:        partsWithStatus.filter((p) => releasedIds.has(p.tmdbId)),
    upcomingParts: partsWithStatus.filter((p) => !releasedIds.has(p.tmdbId)),
  };

  if (result.outcome === 'kept') countCacheRead('franchise', 'old_served');
  return NextResponse.json(response);
});
