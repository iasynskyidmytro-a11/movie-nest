import { NextResponse } from 'next/server';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getSessionUserId } from '@/lib/auth/require-user';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

// ─── PATCH /api/movies/watchlist ──────────────────────────────────────────────
// Bulk-toggles inWatchList across the active page (Nest or Wishlist) with one
// statement instead of N PATCHes. Only rows that need the flip match, so a
// no-op press costs one indexed query. The records of hidden titles are not on the
// page, so they keep their mark.
//
// Body: { inWatchList: boolean, inWishList: boolean }
//   - inWatchList: the target state (true = "Add All", false = "Clear")
//   - inWishList:  scope - false targets Nest, true targets Wishlist
//
// Edits of selected ids go through POST /api/movies/watchlist/sync.

export const PATCH = noStore(async function PATCH(request: Request) {
    const userId = await getSessionUserId();
    if (!userId) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!isSameOrigin(request)) return forbiddenResponse();

    try {
        const body = (await request.json().catch(() => null)) as { inWatchList?: unknown; inWishList?: unknown } | null;
        if (
            typeof body?.inWatchList !== 'boolean' ||
            typeof body.inWishList !== 'boolean'
        ) {
            return NextResponse.json(
                { error: 'Invalid body - expected { inWatchList: boolean, inWishList: boolean }' },
                { status: 400 },
            );
        }

        // Raw SQL for the order in which the rows are locked. Why it matters, and why
        // the time names its zone: /api/movies/move/bulk.
        const count = await prisma.$executeRaw`
            UPDATE "UserMedia" um
            SET "inWatchList" = ${body.inWatchList}, "updatedAt" = ${new Date()}::timestamptz AT TIME ZONE 'UTC'
            FROM (
                SELECT own.id
                FROM "UserMedia" own
                JOIN "MediaItem" m ON m.id = own."mediaItemId"
                WHERE own."userId" = ${userId} AND own."inWishList" = ${body.inWishList}
                  AND own."inWatchList" <> ${body.inWatchList} AND m.adult = false
                ORDER BY own.id
                FOR UPDATE OF own
            ) AS locked
            WHERE um.id = locked.id
        `;

        return NextResponse.json({ count });
    } catch (error) {
        logError('Failed to bulk update watchlist', error);
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
    }
});
