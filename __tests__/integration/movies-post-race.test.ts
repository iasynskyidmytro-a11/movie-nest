import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

vi.mock('@/lib/prisma', () => ({
    prisma: {
        userMedia: {
            findUnique: vi.fn(),
            create:     vi.fn(),
        },
    },
}));

vi.mock('@/lib/media-item-service', () => ({
    getOrCreateMediaItem:      vi.fn(),
    fetchPeopleForMedia:       vi.fn().mockResolvedValue({ directors: [], writers: [], cast: [], creators: [] }),
    fetchPeopleForMediaBatch:  vi.fn(),
}));

vi.mock('@/lib/format-user-media', () => ({
    formatUserMedia: vi.fn((um) => ({ id: 'formatted', um })),
}));

// Stand up a minimal Prisma error class that satisfies the route's
// `error instanceof Prisma.PrismaClientKnownRequestError` check.
import { Prisma } from '@prisma/client';

import { POST as moviesPostRoute } from '@/app/api/movies/route';
import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { getOrCreateMediaItem } from '@/lib/media-item-service';

const USER_ID = 'user_test_abc';
const BASE = 'http://localhost:3000';

// isSameOrigin compares request Origin to process.env.NEXT_PUBLIC_APP_URL.
// Pin it to BASE so the same-origin path is deterministic in tests; the
// F6 csrf-defense block below toggles Origin per case.
const ORIG_APP_URL = process.env.NEXT_PUBLIC_APP_URL;
beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = BASE;
    vi.clearAllMocks();
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: USER_ID } } as any);
});
afterEach(() => {
    if (ORIG_APP_URL === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else                            process.env.NEXT_PUBLIC_APP_URL = ORIG_APP_URL;
});

function makeRequest(body: unknown, originHeader?: string | null) {
    const headers: HeadersInit = { 'content-type': 'application/json' };
    if (originHeader !== undefined && originHeader !== null) {
        (headers as Record<string, string>).origin = originHeader;
    }
    return new NextRequest(`${BASE}/api/movies`, {
        method: 'POST',
        body:   JSON.stringify(body),
        headers,
    });
}

const FAKE_MEDIA_ITEM = {
    id:        'media_cuid_1',
    tmdbId:    550,
    mediaType: 'movie',
};

// F3 — race recovery on POST /api/movies when concurrent insert wins.
describe('POST /api/movies — F3 race recovery on P2002', () => {

    it('returns 200 with existing UserMedia row when create hits P2002 (concurrent insert)', async () => {
        vi.mocked(getOrCreateMediaItem).mockResolvedValue(FAKE_MEDIA_ITEM as any);
        // First findUnique (line ~108): no existing row → proceeds to create.
        // Second findUnique (in catch P2002 branch): the concurrent insert
        // has now committed, so we DO find a row this time.
        const RACE_WINNER_ROW = { id: 'um_cuid', userId: USER_ID, mediaItemId: 'media_cuid_1', mediaItem: FAKE_MEDIA_ITEM };
        vi.mocked(prisma.userMedia.findUnique)
            .mockResolvedValueOnce(null)                    // pre-create lookup
            .mockResolvedValueOnce(RACE_WINNER_ROW as any); // catch-branch lookup

        // create rejects with the canonical P2002 unique-constraint error.
        const p2002 = new Prisma.PrismaClientKnownRequestError(
            'Unique constraint failed on the fields: (`userId`,`mediaItemId`)',
            { code: 'P2002', clientVersion: 'test' } as any,
        );
        vi.mocked(prisma.userMedia.create).mockRejectedValue(p2002);

        const res = await moviesPostRoute(makeRequest({ id: 'tmdb-movie-550' }));

        expect(res.status).toBe(200);
        const body = await res.json();
        // formatUserMedia mock echoes back the row it received — verify the
        // race-winner row is what's returned (not a "failed" payload).
        expect(body).toMatchObject({ id: 'formatted', um: RACE_WINNER_ROW });
        // Defensive: we did exactly two findUnique calls (pre-create + post-P2002).
        expect(prisma.userMedia.findUnique).toHaveBeenCalledTimes(2);
    });

    it('still returns 500 on non-P2002 errors (DB outage, etc.)', async () => {
        vi.mocked(getOrCreateMediaItem).mockResolvedValue(FAKE_MEDIA_ITEM as any);
        vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
        // A different Prisma error code (e.g., connection failure) must
        // NOT be reinterpreted as success.
        const otherPrismaErr = new Prisma.PrismaClientKnownRequestError(
            'Connection lost',
            { code: 'P1001', clientVersion: 'test' } as any,
        );
        vi.mocked(prisma.userMedia.create).mockRejectedValue(otherPrismaErr);

        const res = await moviesPostRoute(makeRequest({ id: 'tmdb-movie-550' }));

        expect(res.status).toBe(500);
        const body = await res.json();
        expect(body.error).toBe('Failed to add to library');
    });

    it('falls through to 500 if P2002 fires but no row is findable (defensive)', async () => {
        vi.mocked(getOrCreateMediaItem).mockResolvedValue(FAKE_MEDIA_ITEM as any);
        // Both lookups return null — the "shouldn't happen" branch.
        vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
        const p2002 = new Prisma.PrismaClientKnownRequestError(
            'Unique constraint failed',
            { code: 'P2002', clientVersion: 'test' } as any,
        );
        vi.mocked(prisma.userMedia.create).mockRejectedValue(p2002);

        const res = await moviesPostRoute(makeRequest({ id: 'tmdb-movie-550' }));

        expect(res.status).toBe(500);
    });
});

// F6 — CSRF defense-in-depth sweep added isSameOrigin to POST /api/movies.
// Same check now lives on the other 6 swept routes (account/region,
// movies/[id] PATCH+DELETE, movies/move/bulk, movies/watchlist,
// movies/watchlist/sync, people/import). Representative coverage —
// per-route tests would add mock-harness churn without new signal.
describe('POST /api/movies — F6 isSameOrigin CSRF defense', () => {

    it('returns 403 when Origin header is a foreign origin', async () => {
        vi.mocked(getOrCreateMediaItem).mockResolvedValue(FAKE_MEDIA_ITEM as any);

        const res = await moviesPostRoute(
            makeRequest({ id: 'tmdb-movie-550' }, 'https://evil.example.com'),
        );

        expect(res.status).toBe(403);
        // Origin rejection must short-circuit BEFORE any DB lookup —
        // the route should not have called getOrCreateMediaItem.
        expect(getOrCreateMediaItem).not.toHaveBeenCalled();
    });

    it('proceeds normally when Origin matches NEXT_PUBLIC_APP_URL', async () => {
        vi.mocked(getOrCreateMediaItem).mockResolvedValue(FAKE_MEDIA_ITEM as any);
        vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
        vi.mocked(prisma.userMedia.create).mockResolvedValue({
            id: 'um_cuid', userId: USER_ID, mediaItemId: 'media_cuid_1', mediaItem: FAKE_MEDIA_ITEM,
        } as any);

        const res = await moviesPostRoute(
            makeRequest({ id: 'tmdb-movie-550' }, BASE),
        );

        // Not 403 — origin matches; not 401 — session is mocked.
        // Any 2xx or business-logic 4xx/5xx is fine; we just verify the
        // guard didn't bounce us.
        expect(res.status).not.toBe(403);
        expect(getOrCreateMediaItem).toHaveBeenCalled();
    });

    it('proceeds normally when Origin header is absent (server-to-server / non-browser)', async () => {
        vi.mocked(getOrCreateMediaItem).mockResolvedValue(FAKE_MEDIA_ITEM as any);
        vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
        vi.mocked(prisma.userMedia.create).mockResolvedValue({
            id: 'um_cuid', userId: USER_ID, mediaItemId: 'media_cuid_1', mediaItem: FAKE_MEDIA_ITEM,
        } as any);

        // No Origin header → isSameOrigin returns true (documented behavior
        // for non-browser callers per lib/request-security.ts:10).
        const res = await moviesPostRoute(makeRequest({ id: 'tmdb-movie-550' }));

        expect(res.status).not.toBe(403);
    });
});
