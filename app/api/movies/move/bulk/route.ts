import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getSessionUserId } from '@/lib/auth/require-user';
import { parseLibraryId } from '@/lib/library-id';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

// ─── POST /api/movies/move/bulk ───────────────────────────────────────────────
// Bulk move of library rows between Nest and Wishlist; the destination is the
// inverse of `fromWishList`. Like the single-row move (PATCH /api/movies/[id]
// with `inWishList` only), it changes the bucket and leaves `inWatchList` alone.
//
// Body: { fromWishList: boolean, ids: string[] }
//   - fromWishList: the current page (false = Nest, true = Wishlist). It also
//     scopes the update, so a stale /nest tab cannot move /wishlist rows.
//   - ids: library ids ("tmdb-movie-123"), 1..MAX_IDS, resolved to UserMedia
//     rows via the MediaItem composite key.
//
// Response: { moved: number } - the rows actually flipped, not the request
// size. Rows outside the scope (e.g. already in the destination) are skipped.

// Covers any realistic library. The ids go to PostgreSQL as arrays, each of them
// one value of the statement: a list of single values ends at 32,767.
const MAX_IDS = 50000;

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(v => typeof v === 'string' && v.length > 0);
}

export const POST = noStore(async function POST(request: Request) {
    const userId = await getSessionUserId();
    if (!userId) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!isSameOrigin(request)) return forbiddenResponse();

    try {
        const body = (await request.json().catch(() => null)) as { fromWishList?: unknown; ids?: unknown } | null;
        if (
            typeof body?.fromWishList !== 'boolean' ||
            !isStringArray(body.ids) ||
            body.ids.length === 0 ||
            body.ids.length > MAX_IDS
        ) {
            return NextResponse.json(
                { error: `Invalid body - expected { fromWishList: boolean, ids: string[] (1..${MAX_IDS}) }` },
                { status: 400 },
            );
        }

        const ids = body.ids;

        const named = ids.map(parseLibraryId).filter((id) => id !== null);
        if (named.length === 0) {
            return NextResponse.json({ moved: 0 });
        }

        // One statement: no row of the library is read into the memory of the server,
        // and the move is made as a whole or not at all. Ids that name nothing of this
        // user's, rows of the other bucket (a stale tab cannot cross over) and hidden
        // titles are passed over. Every row that is left flips, so each gets a new
        // `bucketEnteredAt`; inWatchList is a separate marker and stays as it is.
        //
        // The rows are locked in the order of their ids, here and in the two routes
        // under /api/movies/watchlist. Two requests that lock the same rows in different
        // orders wait for each other, and PostgreSQL ends one of them. A row that
        // changed during the wait is looked at again.
        //
        // The columns hold UTC without a zone: a bare time would be stored in the time
        // zone that the database server is set to.
        const now = Prisma.sql`${new Date()}::timestamptz AT TIME ZONE 'UTC'`;
        const moved = await prisma.$executeRaw`
            UPDATE "UserMedia" um
            SET "inWishList" = ${!body.fromWishList}, "bucketEnteredAt" = ${now}, "updatedAt" = ${now}
            FROM (
                SELECT own.id
                FROM unnest(${named.map((id) => id.mediaType)}::text[], ${named.map((id) => id.tmdbId)}::int[]) AS named("mediaType", "tmdbId")
                JOIN "MediaItem" m ON m."mediaType" = named."mediaType" AND m."tmdbId" = named."tmdbId"
                JOIN "UserMedia" own ON own."mediaItemId" = m.id
                WHERE own."userId" = ${userId} AND own."inWishList" = ${body.fromWishList} AND m.adult = false
                ORDER BY own.id
                FOR UPDATE OF own
            ) AS locked
            WHERE um.id = locked.id
        `;

        return NextResponse.json({ moved });
    } catch (error) {
        logError('Failed to bulk move', error);
        return NextResponse.json({ error: 'Failed to move' }, { status: 500 });
    }
});
