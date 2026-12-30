import { NextResponse } from 'next/server';
import { VISIBLE_TITLE } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getSessionUserId } from '@/lib/auth/require-user';
import { fetchPeopleForMedia } from '@/lib/media-item-service';
import { parseLibraryId } from '@/lib/library-id';
import { formatUserMedia, type UserMediaWithMediaItem } from '@/lib/format-user-media';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

interface Params {
    params: Promise<{ id: string }>;
}

// Resolve UserMedia from URL param. Expects the canonical
// "tmdb-{mediaType}-{tmdbId}" format — mediaType is read inline from the id,
// disambiguating the composite (tmdbId, mediaType) unique key on MediaItem.
// The record of a hidden title is not found: it can be neither read nor changed
// nor deleted, and is there again when the title is.
type ResolveResult =
    | { kind: 'ok'; um: UserMediaWithMediaItem }
    | { kind: 'not-found' };

async function resolveUserMedia(
    movieId: string,
    userId: string,
): Promise<ResolveResult> {
    const parsed = parseLibraryId(movieId);
    if (!parsed) return { kind: 'not-found' };

    const um = await prisma.userMedia.findFirst({
        where:   { userId, mediaItem: { tmdbId: parsed.tmdbId, mediaType: parsed.mediaType, ...VISIBLE_TITLE } },
        include: { mediaItem: true },
    });
    return um ? { kind: 'ok', um } : { kind: 'not-found' };
}

// ─── GET /api/movies/[id] ─────────────────────────────────────────────────────
// Full UserMedia + MediaItem + clickable-people projection for one library
// item. The dashboard lazy-loads detail-only fields with it when a row is
// selected; the /nest and /wishlist pages send only list-shape fields.

export const GET = noStore(async function GET(_request: Request, { params }: Params) {
    const userId = await getSessionUserId();
    if (!userId) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    try {
        const { id: movieId } = await params;

        const result = await resolveUserMedia(movieId, userId);
        if (result.kind === 'not-found') {
            return NextResponse.json({ error: 'Not found' }, { status: 404 });
        }

        const people = await fetchPeopleForMedia(
            result.um.mediaItem.tmdbId,
            result.um.mediaItem.mediaType,
        );
        return NextResponse.json(formatUserMedia(result.um, people));
    } catch (error) {
        logError('Failed to fetch movie', error);
        return NextResponse.json({ error: 'Failed to fetch' }, { status: 500 });
    }
});

// ─── PATCH /api/movies/[id] ───────────────────────────────────────────────────

// The date a row had before a move, sent back by "Undo" so the row does not
// look newly added (the Recent filter reads `bucketEnteredAt`). `null` is a
// legacy row that never had one. A non-date or a future date is not a
// restore: the caller stamps "now". No lower bound on purpose: the database
// writes `createdAt` a moment AFTER the app computes `bucketEnteredAt`, so
// "not before createdAt" would refuse every row that was never moved.
function parseRestoredBucketEnteredAt(
    raw: unknown,
): { restore: true; value: Date | null } | { restore: false } {
    if (raw === null) return { restore: true, value: null };
    if (typeof raw !== 'string') return { restore: false };
    const value = new Date(raw);
    const time = value.getTime();
    if (Number.isNaN(time) || time > Date.now()) return { restore: false };
    return { restore: true, value };
}

export const PATCH = noStore(async function PATCH(request: Request, { params }: Params) {
    const userId = await getSessionUserId();
    if (!userId) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!isSameOrigin(request)) return forbiddenResponse();

    try {
        const body = (await request.json().catch(() => null)) as {
            inWatchList?:          unknown;
            inWishList?:           unknown;
            posterPathOverride?:   unknown;
            backdropPathOverride?: unknown;
            backdropHidden?:       unknown;
            bucketEnteredAt?:      unknown;
        } | null;
        if (
            typeof body !== 'object' ||
            body === null ||
            Array.isArray(body) ||
            (body.inWatchList !== undefined && typeof body.inWatchList !== 'boolean') ||
            (body.inWishList  !== undefined && typeof body.inWishList  !== 'boolean')
        ) {
            return NextResponse.json(
                { error: 'Invalid body - expected an object where inWatchList and inWishList, if present, are true or false' },
                { status: 400 },
            );
        }
        const { id: movieId } = await params;

        const result = await resolveUserMedia(movieId, userId);
        if (result.kind === 'not-found') {
            return NextResponse.json({ error: 'Not found' }, { status: 404 });
        }

        const data: {
            inWatchList?:        boolean;
            inWishList?:         boolean;
            posterPathOverride?: string | null;
            backdropPathOverride?: string | null;
            backdropHidden?:     boolean;
            bucketEnteredAt?:    Date | null;
        } = {};
        if (body.inWatchList !== undefined) data.inWatchList = body.inWatchList;
        if (body.inWishList  !== undefined) data.inWishList  = body.inWishList;
        // posterPathOverride: a TMDB file_path to set, or null to reset;
        // anything else is ignored. The `/...` shape check keeps arbitrary
        // URLs out of the database.
        if (typeof body.posterPathOverride === 'string' && /^\/[A-Za-z0-9._-]+$/.test(body.posterPathOverride)) {
            data.posterPathOverride = body.posterPathOverride;
        } else if (body.posterPathOverride === null) {
            data.posterPathOverride = null;
        }
        // backdropPathOverride - the frame behind the details pane - takes the
        // same shapes: a TMDB file_path, or null for the title's own backdrop.
        if (typeof body.backdropPathOverride === 'string' && /^\/[A-Za-z0-9._-]+$/.test(body.backdropPathOverride)) {
            data.backdropPathOverride = body.backdropPathOverride;
        } else if (body.backdropPathOverride === null) {
            data.backdropPathOverride = null;
        }
        // backdropHidden - no frame behind the pane at all - is a boolean;
        // anything else is ignored.
        if (typeof body.backdropHidden === 'boolean') data.backdropHidden = body.backdropHidden;

        // Stamp `bucketEnteredAt` only when `inWishList` actually flips: a
        // repeated value or a watchlist/poster-only PATCH must not advance it,
        // or the Recent filter would re-include rows on unrelated edits.
        //
        // A flip that carries `bucketEnteredAt` is the undo of a move: the
        // previous date is put back instead of "now". Without a flip the
        // field is ignored, so it cannot re-date a row that is not moving.
        const flips = data.inWishList !== undefined && data.inWishList !== result.um.inWishList;
        if (flips) {
            const restored = parseRestoredBucketEnteredAt(body.bucketEnteredAt);
            data.bucketEnteredAt = restored.restore ? restored.value : new Date();
        }

        const updated = await prisma.userMedia.update({
            where:   { id: result.um.id },
            data,
            include: { mediaItem: true },
        });

        const people = await fetchPeopleForMedia(updated.mediaItem.tmdbId, updated.mediaItem.mediaType);
        const formatted = formatUserMedia(updated, people);
        if (!flips) return NextResponse.json(formatted);
        // A real flip also reports the date the row had before it. That is
        // how the client knows a move happened (no flip - nothing to undo)
        // and what to send back if the user presses "Undo".
        const previous = result.um.bucketEnteredAt;
        return NextResponse.json({
            ...formatted,
            previousBucketEnteredAt: previous instanceof Date ? previous.toISOString() : null,
        });
    } catch (error) {
        logError('Failed to update', error);
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
    }
});

export const DELETE = noStore(async function DELETE(request: Request, { params }: Params) {
    const userId = await getSessionUserId();
    if (!userId) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!isSameOrigin(request)) return forbiddenResponse();

    try {
        const { id: movieId } = await params;

        const result = await resolveUserMedia(movieId, userId);
        if (result.kind === 'not-found') {
            return NextResponse.json({ error: 'Not found' }, { status: 404 });
        }

        await prisma.userMedia.delete({ where: { id: result.um.id } });
        return NextResponse.json({ ok: true });
    } catch (error) {
        logError('Failed to delete', error);
        return NextResponse.json({ error: 'Failed to delete' }, { status: 500 });
    }
});
