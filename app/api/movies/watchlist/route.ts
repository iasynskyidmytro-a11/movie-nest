import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

// ─── PATCH /api/movies/watchlist ──────────────────────────────────────────────
// Bulk-toggles inWatchList across the active page (Nest or Wishlist) with one
// updateMany instead of N PATCHes. Only rows that need the flip match, so a
// no-op press costs one indexed query.
//
// Body: { inWatchList: boolean, inWishList: boolean }
//   - inWatchList: the target state (true = "Add All", false = "Clear")
//   - inWishList:  scope - false targets Nest, true targets Wishlist
//
// Edits of selected ids go through POST /api/movies/watchlist/sync.

export const PATCH = noStore(async function PATCH(request: Request) {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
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

        const result = await prisma.userMedia.updateMany({
            where: {
                userId:      session.user.id,
                inWishList:  body.inWishList,
                inWatchList: !body.inWatchList,
            },
            data: { inWatchList: body.inWatchList },
        });

        return NextResponse.json({ count: result.count });
    } catch (error) {
        console.error('Failed to bulk update watchlist:', error);
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
    }
});
