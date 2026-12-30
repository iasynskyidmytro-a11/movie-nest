import { NextResponse } from 'next/server';
import { VISIBLE_TITLE } from '@/lib/adult-content';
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

// Generous defensive bound — covers any realistic personal catalog. The
// underlying SQL splits ids by mediaType into two IN-list lookups, so the
// query plan stays index-friendly well past this number.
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

        // Library ids -> UserMedia row ids, as in /api/movies/watchlist/sync.
        // Malformed ids are dropped, and so are rows of the other bucket (the
        // `inWishList` filter), so a stale tab cannot cross over, and rows of
        // hidden titles.
        const parsed: Array<{ libId: string; tmdbId: number; mediaType: 'movie' | 'tv' }> = [];
        for (const libId of ids) {
            const p = parseLibraryId(libId);
            if (p) parsed.push({ libId, tmdbId: p.tmdbId, mediaType: p.mediaType });
        }

        if (parsed.length === 0) {
            return NextResponse.json({ moved: 0 });
        }

        // Split by mediaType so each branch becomes a single tmdbId IN (...)
        // lookup against the (tmdbId, mediaType) composite unique on MediaItem.
        // A flat OR over 500 relation predicates causes Postgres to plan poorly.
        const movieTmdbIds = parsed.filter(p => p.mediaType === 'movie').map(p => p.tmdbId);
        const tvTmdbIds    = parsed.filter(p => p.mediaType === 'tv'   ).map(p => p.tmdbId);

        const mediaItemOr: Array<{ mediaType: 'movie' | 'tv'; tmdbId: { in: number[] } }> = [];
        if (movieTmdbIds.length > 0) mediaItemOr.push({ mediaType: 'movie', tmdbId: { in: movieTmdbIds } });
        if (tvTmdbIds.length    > 0) mediaItemOr.push({ mediaType: 'tv',    tmdbId: { in: tvTmdbIds    } });

        const userMediaRows = await prisma.userMedia.findMany({
            where: {
                userId,
                inWishList: body.fromWishList,
                mediaItem:  { ...VISIBLE_TITLE, ...(mediaItemOr.length === 1 ? mediaItemOr[0] : { OR: mediaItemOr }) },
            },
            select: { id: true },
        });

        if (userMediaRows.length === 0) {
            return NextResponse.json({ moved: 0 });
        }

        // The `where` matches only rows whose `inWishList` equals
        // `fromWishList`, so every matched row flips and an unconditional
        // `bucketEnteredAt: new Date()` needs no per-row read. inWatchList is
        // a separate marker; a move leaves it as the user set it.
        const result = await prisma.userMedia.updateMany({
            where: {
                id:         { in: userMediaRows.map(r => r.id) },
                inWishList: body.fromWishList,
            },
            data: {
                inWishList:      !body.fromWishList,
                bucketEnteredAt: new Date(),
            },
        });

        return NextResponse.json({ moved: result.count });
    } catch (error) {
        logError('Failed to bulk move', error);
        return NextResponse.json({ error: 'Failed to move' }, { status: 500 });
    }
});
