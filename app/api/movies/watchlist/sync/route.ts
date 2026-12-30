import { NextResponse } from 'next/server';
import { VISIBLE_TITLE } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getSessionUserId } from '@/lib/auth/require-user';
import { parseLibraryId } from '@/lib/library-id';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

// ─── POST /api/movies/watchlist/sync ──────────────────────────────────────────
// Applies a Watchlist diff for the multi-select edit mode: the ids to add and
// the ids to remove, in one Prisma transaction, so a partial failure cannot
// leave a half-applied state.
//
// Body: { inWishList: boolean, add: string[], remove: string[] }
//   - inWishList: scope - false = Nest, true = Wishlist. It still scopes the
//     update, so a stale tab cannot change rows of the other page.
//   - add / remove: library ids (`tmdb-{mediaType}-{tmdbId}`, not UserMedia
//     ids) whose inWatchList flips to true / false; rows already in the
//     target state are skipped.
// add and remove must be disjoint (400 otherwise); their combined length is
// capped; both may be empty (a no-op).
//
// Response: { added, removed } - the actual flips, not the request size.

// Generous defensive bound — covers any realistic personal catalog. The
// underlying SQL splits ids by mediaType into two IN-list lookups, so the
// query plan stays index-friendly well past this number.
const MAX_TOTAL = 50000;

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
        const body = (await request.json().catch(() => null)) as { inWishList?: unknown; add?: unknown; remove?: unknown } | null;
        if (
            typeof body?.inWishList !== 'boolean' ||
            !isStringArray(body.add) ||
            !isStringArray(body.remove)
        ) {
            return NextResponse.json(
                { error: 'Invalid body - expected { inWishList: boolean, add: string[], remove: string[] }' },
                { status: 400 },
            );
        }

        const { add, remove } = body;

        if (add.length + remove.length > MAX_TOTAL) {
            return NextResponse.json(
                { error: `Too many ids - combined add+remove must be ≤ ${MAX_TOTAL}` },
                { status: 400 },
            );
        }

        const overlap = add.find(id => remove.includes(id));
        if (overlap) {
            return NextResponse.json(
                { error: 'add and remove must be disjoint sets' },
                { status: 400 },
            );
        }

        if (add.length === 0 && remove.length === 0) {
            return NextResponse.json({ added: 0, removed: 0 });
        }

        // Library ids -> UserMedia row ids through the MediaItem (tmdbId,
        // mediaType) key. Malformed ids are dropped, and so are rows of the
        // other bucket (the `inWishList` filter) and of hidden titles.
        const parsed: Array<{ libId: string; tmdbId: number; mediaType: 'movie' | 'tv' }> = [];
        for (const libId of [...add, ...remove]) {
            const p = parseLibraryId(libId);
            if (p) parsed.push({ libId, tmdbId: p.tmdbId, mediaType: p.mediaType });
        }

        // Split by mediaType so each branch becomes a single tmdbId IN (...)
        // lookup against the (tmdbId, mediaType) composite unique on MediaItem.
        // A flat OR over 500 relation predicates causes Postgres to plan poorly
        // — splitting drops a 500-id sync from ~5s to sub-second.
        const movieTmdbIds = parsed.filter(p => p.mediaType === 'movie').map(p => p.tmdbId);
        const tvTmdbIds    = parsed.filter(p => p.mediaType === 'tv'   ).map(p => p.tmdbId);

        const mediaItemOr: Array<{ mediaType: 'movie' | 'tv'; tmdbId: { in: number[] } }> = [];
        if (movieTmdbIds.length > 0) mediaItemOr.push({ mediaType: 'movie', tmdbId: { in: movieTmdbIds } });
        if (tvTmdbIds.length    > 0) mediaItemOr.push({ mediaType: 'tv',    tmdbId: { in: tvTmdbIds    } });

        const userMediaRows = mediaItemOr.length === 0 ? [] : await prisma.userMedia.findMany({
            where: {
                userId,
                inWishList: body.inWishList,
                mediaItem:  { ...VISIBLE_TITLE, ...(mediaItemOr.length === 1 ? mediaItemOr[0] : { OR: mediaItemOr }) },
            },
            select: {
                id:        true,
                mediaItem: { select: { tmdbId: true, mediaType: true } },
            },
        });

        // Library id -> UserMedia row id. Ids missing here do not exist for
        // this user or sit in the other bucket; they are skipped.
        const libIdToUmId = new Map<string, string>();
        for (const row of userMediaRows) {
            libIdToUmId.set(`tmdb-${row.mediaItem.mediaType}-${row.mediaItem.tmdbId}`, row.id);
        }

        const addUmIds:    string[] = [];
        const removeUmIds: string[] = [];
        for (const libId of add)    { const um = libIdToUmId.get(libId); if (um) addUmIds.push(um); }
        for (const libId of remove) { const um = libIdToUmId.get(libId); if (um) removeUmIds.push(um); }

        if (addUmIds.length === 0 && removeUmIds.length === 0) {
            return NextResponse.json({ added: 0, removed: 0 });
        }

        const ops = [];
        if (addUmIds.length > 0) {
            ops.push(prisma.userMedia.updateMany({
                where: {
                    id:          { in: addUmIds },
                    inWatchList: false,
                },
                data: { inWatchList: true },
            }));
        }
        if (removeUmIds.length > 0) {
            ops.push(prisma.userMedia.updateMany({
                where: {
                    id:          { in: removeUmIds },
                    inWatchList: true,
                },
                data: { inWatchList: false },
            }));
        }

        const results = await prisma.$transaction(ops);
        const added   = addUmIds.length    > 0 ? results[0].count                              : 0;
        const removed = removeUmIds.length > 0 ? results[addUmIds.length > 0 ? 1 : 0].count    : 0;

        return NextResponse.json({ added, removed });
    } catch (error) {
        logError('Failed to sync watchlist diff', error);
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
    }
});
