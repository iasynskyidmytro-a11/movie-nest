import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  getCollectionWithRefresh,
  getReleasedCollectionParts,
  getUpcomingCollectionParts,
  type MovieCollectionPart,
} from '@/lib/movie-collection-service';
import { noStore } from '@/lib/no-store';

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
// Parts whose MediaItem is soft-deleted are dropped (DATABASE.md, "Soft-delete"); parts
// never imported keep EMPTY_LIBRARY_STATUS - the "add me" case of the modal.
async function attachLibraryStatus(
  parts: MovieCollectionPart[],
  userId: string,
): Promise<PartWithStatus[]> {
  if (parts.length === 0) return [];

  const tmdbIds = Array.from(new Set(parts.map((p) => p.tmdbId)));

  const mediaItems = await prisma.mediaItem.findMany({
    where:  { mediaType: 'movie', tmdbId: { in: tmdbIds } },
    select: { id: true, tmdbId: true, tmdbDeletedAt: true },
  });

  const mediaItemByTmdbId = new Map<number, { id: string }>();
  const deletedTmdbIds    = new Set<number>();
  for (const m of mediaItems) {
    if (m.tmdbDeletedAt) {
      deletedTmdbIds.add(m.tmdbId);
      continue;
    }
    mediaItemByTmdbId.set(m.tmdbId, { id: m.id });
  }

  const userMediaByMediaId = new Map<
    string,
    { id: string; inWatchList: boolean; inWishList: boolean }
  >();
  const liveMediaItemIds = mediaItems
    .filter((m) => !m.tmdbDeletedAt)
    .map((m) => m.id);
  if (liveMediaItemIds.length > 0) {
    const userMedia = await prisma.userMedia.findMany({
      where:  { userId, mediaItemId: { in: liveMediaItemIds } },
      select: { id: true, mediaItemId: true, inWatchList: true, inWishList: true },
    });
    for (const um of userMedia) userMediaByMediaId.set(um.mediaItemId, um);
  }

  return parts
    .filter((p) => !deletedTmdbIds.has(p.tmdbId))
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
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (Number.isNaN(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid collection id' }, { status: 400 });
  }

  // Default options: TTL refresh on stale, no diff-skip (syncedAt must
  // bump on every fetch or the row will re-fetch forever after TTL),
  // soft-deleted rows collapse to `not_found` (same 404 response).
  let result;
  try {
    result = await getCollectionWithRefresh(id);
  } catch (err) {
    console.error(`Failed to fetch collection ${id}:`, err);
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
  // dates dropped), always with 200: callers decide by `parts.length >= 2`
  // whether to show the franchise. 404 is only for collections deleted
  // upstream or never existing, not for "too few released parts". Films
  // still to come ride along separately in `upcomingParts`.
  const cached = result.row;
  const storedParts = cached.partsJson as unknown as MovieCollectionPart[];
  const releasedParts = getReleasedCollectionParts(storedParts);
  const upcomingParts = getUpcomingCollectionParts(storedParts);

  // The library-status overlay and the per-user poster override are
  // independent reads, so they run in parallel. The override lookup is a
  // point query on the unique (userId, collectionId) index.
  const [partsWithStatus, override] = await Promise.all([
    // One overlay for both lists (two queries, not four); split below.
    attachLibraryStatus([...releasedParts, ...upcomingParts], session.user.id),
    prisma.userMovieCollection.findUnique({
      where:  { userId_collectionId: { userId: session.user.id, collectionId: id } },
      select: { posterPathOverride: true },
    }),
  ]);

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

  return NextResponse.json(response);
});
