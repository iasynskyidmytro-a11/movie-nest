import { NextResponse } from 'next/server';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getSessionUserId } from '@/lib/auth/require-user';
import { buildLibraryId, parseLibraryId } from '@/lib/library-id';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

// ─── POST /api/movies/watchlist/sync ──────────────────────────────────────────
// Applies a Watchlist diff for the multi-select edit mode: the ids to add and
// the ids to remove, in one statement, so a partial failure cannot leave a
// half-applied state.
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

// Covers any realistic library. The ids go to PostgreSQL as arrays, each of them
// one value of the statement: a list of single values ends at 32,767.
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

        // A Set: with as many ids as the limit above allows, comparing each with
        // every other one stops the whole server for more than a second.
        const removeIds = new Set(remove);
        if (add.some(id => removeIds.has(id))) {
            return NextResponse.json(
                { error: 'add and remove must be disjoint sets' },
                { status: 400 },
            );
        }

        // An id counts only as the app writes it: with a zero before the number the two
        // lists could name one title, and the check above would not see it.
        const named = [...add.map((id) => ({ id, mark: true })), ...remove.map((id) => ({ id, mark: false }))].flatMap(({ id, mark }) => {
            const title = parseLibraryId(id);
            return title && buildLibraryId(title.tmdbId, title.mediaType) === id ? [{ ...title, mark }] : [];
        });
        if (named.length === 0) {
            return NextResponse.json({ added: 0, removed: 0 });
        }

        // One statement for both lists, without reading the library into the memory of
        // the server. Why the rows are locked first, in this order, and why the time
        // names its zone: /api/movies/move/bulk. Ids that name nothing of this user's,
        // rows of the other bucket and hidden titles are passed over.
        const [changed] = await prisma.$queryRaw<Array<{ added: number; removed: number }>>`
            WITH locked AS (
                SELECT own.id, named.mark
                FROM unnest(${named.map((id) => id.mediaType)}::text[], ${named.map((id) => id.tmdbId)}::int[], ${named.map((id) => id.mark)}::boolean[])
                    AS named("mediaType", "tmdbId", mark)
                JOIN "MediaItem" m ON m."mediaType" = named."mediaType" AND m."tmdbId" = named."tmdbId"
                JOIN "UserMedia" own ON own."mediaItemId" = m.id
                WHERE own."userId" = ${userId} AND own."inWishList" = ${body.inWishList}
                  AND own."inWatchList" <> named.mark AND m.adult = false
                ORDER BY own.id
                FOR UPDATE OF own
            ), changed AS (
                UPDATE "UserMedia" um
                SET "inWatchList" = locked.mark, "updatedAt" = ${new Date()}::timestamptz AT TIME ZONE 'UTC'
                FROM locked
                WHERE um.id = locked.id
                RETURNING um."inWatchList"
            )
            SELECT count(*) FILTER (WHERE "inWatchList")::int AS added, count(*) FILTER (WHERE NOT "inWatchList")::int AS removed
            FROM changed
        `;

        return NextResponse.json({ added: changed.added, removed: changed.removed });
    } catch (error) {
        logError('Failed to sync watchlist diff', error);
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
    }
});
