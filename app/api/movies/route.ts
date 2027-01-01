import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { AdultTitleError } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getSessionUserId } from '@/lib/auth/require-user';
import { getOrCreateMediaItem, fetchPeopleForMedia } from '@/lib/media-item-service';
import { buildLibraryId, parseLibraryId } from '@/lib/library-id';
import { formatUserMedia } from '@/lib/format-user-media';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

// ─── GET /api/movies ──────────────────────────────────────────────────────────
// `?summary=1`: the whole library as `{ id, inWishList }[]`, for the "already in
// library" badges on /discover. Anything else is a 400: a library has no limit of
// size, and with every field of its titles one request can take more memory than
// the server has. The details of one title: GET /api/movies/[id].

export const GET = noStore(async function GET(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  if (new URL(request.url).searchParams.get('summary') !== '1') {
    return NextResponse.json({ error: 'Invalid request - expected ?summary=1' }, { status: 400 });
  }

  try {
    // Raw SQL for the join: Prisma reads the titles with a second query that names
    // every title of the library, and a large one then takes several times the memory.
    const rows = await prisma.$queryRaw<Array<{ tmdbId: number; mediaType: 'movie' | 'tv'; inWishList: boolean }>>`
      SELECT m."tmdbId", m."mediaType", um."inWishList"
      FROM "UserMedia" um
      JOIN "MediaItem" m ON m.id = um."mediaItemId"
      WHERE um."userId" = ${userId} AND m.adult = false
    `;
    return NextResponse.json(
      rows.map((r) => ({ id: buildLibraryId(r.tmdbId, r.mediaType), inWishList: r.inWishList })),
    );
  } catch (error) {
    logError('Failed to fetch library', error);
    return NextResponse.json([], { status: 500 });
  }
});

export const POST = noStore(async function POST(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSameOrigin(request)) return forbiddenResponse();

  // Lifted to function scope so the P2002 recovery branch in catch can
  // reach mediaItem.id / .tmdbId / .mediaType without re-parsing the body
  // (which is also scoped to the try block).
  let mediaItem: Awaited<ReturnType<typeof getOrCreateMediaItem>> | null = null;

  try {
    const body = (await request.json().catch(() => null)) as { id?: unknown; inWishList?: unknown } | null;

    if (typeof body?.id !== 'string') {
      return NextResponse.json(
        { error: 'Invalid id format - expected tmdb-{mediaType}-{tmdbId}' },
        { status: 400 },
      );
    }
    const parsed = parseLibraryId(body.id);
    if (!parsed) {
      return NextResponse.json(
        { error: 'Invalid id format - expected tmdb-{mediaType}-{tmdbId}' },
        { status: 400 },
      );
    }
    const { tmdbId, mediaType } = parsed;
    const { inWishList = false } = body;
    if (typeof inWishList !== 'boolean') {
      return NextResponse.json({ error: 'Invalid inWishList - expected true or false' }, { status: 400 });
    }

    mediaItem = await getOrCreateMediaItem(tmdbId, mediaType, tmdbActionLimit(userId));

    const existing = await prisma.userMedia.findUnique({
      where:   { userId_mediaItemId: { userId, mediaItemId: mediaItem.id } },
      include: { mediaItem: true },
    });

    if (existing) {
      // Already in library — return current state
      const people = await fetchPeopleForMedia(mediaItem.tmdbId, mediaItem.mediaType);
      return NextResponse.json(formatUserMedia(existing, people));
    }

    const userMedia = await prisma.userMedia.create({
      data: {
        userId,
        mediaItemId:     mediaItem.id,
        inWatchList:     true,
        inWishList,
        bucketEnteredAt: new Date(),
      },
      include: { mediaItem: true },
    });

    const people = await fetchPeopleForMedia(mediaItem.tmdbId, mediaItem.mediaType);
    // `created` says THIS request made the row. Only then may the client's
    // "Undo" delete it: the two other answers of this handler ("already in
    // library" above, the lost create race below) return a row that was
    // there before, and they do not carry the flag.
    return NextResponse.json({ ...formatUserMedia(userMedia, people), created: true });
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    if (error instanceof AdultTitleError) {
      return NextResponse.json({ error: 'Title is not available' }, { status: 404 });
    }
    // Race recovery: a concurrent POST for the same (userId, mediaItemId),
    // typically a double-click, won the create and this one hit P2002. The
    // existing row is returned: the library is in the intended state either
    // way. Same pattern as app/api/movies/bulk-import/route.ts.
    if (
      mediaItem &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const existing = await prisma.userMedia.findUnique({
        where:   { userId_mediaItemId: { userId, mediaItemId: mediaItem.id } },
        include: { mediaItem: true },
      });
      if (existing) {
        const people = await fetchPeopleForMedia(mediaItem.tmdbId, mediaItem.mediaType);
        return NextResponse.json(formatUserMedia(existing, people));
      }
      // Defensive fall-through: P2002 without a findable row shouldn't
      // happen (P2002 implies the row exists). Drop to generic 500.
    }
    logError('Failed to add to library', error);
    return NextResponse.json({ error: 'Failed to add to library' }, { status: 500 });
  }
});
