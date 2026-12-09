import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

vi.mock('@/lib/prisma', () => ({
    prisma: {
        person: {
            findUnique: vi.fn(),
            findMany:   vi.fn(),
            upsert:     vi.fn(),
        },
        mediaItem: { findMany: vi.fn() },
        userMedia: { findMany: vi.fn() },
        personCredit: { findMany: vi.fn() },
    },
}));

// importOriginal preserves the real `TmdbHttpError` class so the F2 test
// can throw `new TmdbHttpError(404, '/person/...')` and the route's
// `instanceof TmdbHttpError` discriminator fires.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/lib/tmdb')>(),
    getPersonDetails:         vi.fn(),
    getPersonCombinedCredits: vi.fn(),
    searchPerson:             vi.fn(),
}));

vi.mock('@/lib/person-cache', async (orig) => {
    const actual = (await orig()) as Record<string, unknown>;
    return {
        ...actual,
        refreshPersonCache: vi.fn().mockResolvedValue(undefined),
    };
});

import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { refreshPersonCache } from '@/lib/person-cache';
import {
    searchPerson,
    getPersonDetails,
    getPersonCombinedCredits,
    TmdbHttpError,
} from '@/lib/tmdb';
import {
    fetchPeopleForMedia,
    fetchPeopleForMediaBatch,
} from '@/lib/media-item-service';
import { GET as getPersonRoute } from '@/app/api/people/[id]/route';
import { POST as searchPersonRoute } from '@/app/api/people/search/route';
import { POST as importPersonRoute } from '@/app/api/people/import/route';

const USER_ID = 'user_test_abc';
const BASE = 'http://localhost:3000';

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: USER_ID } } as any);
});

// ── /people/[id] ────────────────────────────────────────────────────────────

describe('GET /api/people/[id] — soft-deleted person', () => {

    it('returns 404 for a soft-deleted Person and triggers a background refresh', async () => {
        vi.mocked(prisma.person.findUnique).mockResolvedValue({
            id:              'cuid-x',
            tmdbPersonId:    42,
            name:            'Ghost Person',
            detailsSyncedAt: new Date('2026-04-01'),
            tmdbDeletedAt:   new Date('2026-05-01'),
            personCredits:   [],
        } as any);

        const req = new NextRequest(`${BASE}/api/people/42`);
        const res = await getPersonRoute(req, { params: Promise.resolve({ id: '42' }) });

        expect(res.status).toBe(404);
        // Recovery path: background refresh fires so a TMDb-side restore can
        // undelete on the next request.
        expect(refreshPersonCache).toHaveBeenCalledWith(42);
        // No live TMDb fetch on the 404 reply — bailed before the success branch.
        expect(getPersonDetails).not.toHaveBeenCalled();
        expect(getPersonCombinedCredits).not.toHaveBeenCalled();
    });
});

// F2 — Step 2 TMDb fallback: 404 from TMDb should map to 404, not 502.
describe('GET /api/people/[id] — Step 2 TMDb fallback (F2)', () => {

    it('returns 404 (not 502) when person is missing from DB and TMDb returns 404', async () => {
        // No row in our DB → falls through to Step 2 live TMDb fetch.
        vi.mocked(prisma.person.findUnique).mockResolvedValue(null);
        // TMDb returns 404 for both endpoints (Promise.all rejects on the
        // first; either is enough to trigger the catch).
        vi.mocked(getPersonDetails).mockRejectedValue(
            new TmdbHttpError(404, '/person/99999999?append_to_response=external_ids&language=en-US'),
        );
        vi.mocked(getPersonCombinedCredits).mockRejectedValue(
            new TmdbHttpError(404, '/person/99999999/combined_credits?language=en-US'),
        );

        const req = new NextRequest(`${BASE}/api/people/99999999`);
        const res = await getPersonRoute(req, { params: Promise.resolve({ id: '99999999' }) });

        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.error).toMatch(/not found on TMDb/);
    });

    it('still returns 502 for transient TMDb errors (5xx / network) — discriminator must not over-match', async () => {
        vi.mocked(prisma.person.findUnique).mockResolvedValue(null);
        // 502 from TMDb (e.g., real upstream outage) should NOT be remapped
        // to 404 — that would hide infrastructure problems from monitoring.
        vi.mocked(getPersonDetails).mockRejectedValue(
            new TmdbHttpError(502, '/person/287?append_to_response=external_ids&language=en-US'),
        );
        vi.mocked(getPersonCombinedCredits).mockRejectedValue(
            new TmdbHttpError(502, '/person/287/combined_credits?language=en-US'),
        );

        const req = new NextRequest(`${BASE}/api/people/287`);
        const res = await getPersonRoute(req, { params: Promise.resolve({ id: '287' }) });

        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.error).toBe('Failed to fetch person');
    });

    it('returns 502 for network errors (non-TmdbHttpError) — discriminator must not over-match', async () => {
        vi.mocked(prisma.person.findUnique).mockResolvedValue(null);
        vi.mocked(getPersonDetails).mockRejectedValue(new TypeError('fetch failed'));
        vi.mocked(getPersonCombinedCredits).mockRejectedValue(new TypeError('fetch failed'));

        const req = new NextRequest(`${BASE}/api/people/287`);
        const res = await getPersonRoute(req, { params: Promise.resolve({ id: '287' }) });

        expect(res.status).toBe(502);
    });
});

// ── /people/search ──────────────────────────────────────────────────────────

describe('POST /api/people/search — filters soft-deleted', () => {

    it('passes WHERE tmdbDeletedAt IS NULL to prisma.person.findMany', async () => {
        vi.mocked(prisma.person.findMany).mockResolvedValue([]);
        vi.mocked(searchPerson).mockResolvedValue({ results: [] });

        const req = new NextRequest(`${BASE}/api/people/search`, {
            method: 'POST',
            body:   JSON.stringify({ query: 'spielberg' }),
        });
        await searchPersonRoute(req);

        expect(prisma.person.findMany).toHaveBeenCalledTimes(1);
        const arg = vi.mocked(prisma.person.findMany).mock.calls[0][0];
        expect(arg.where).toEqual({ tmdbDeletedAt: null });
    });
});

// ── /people/import ──────────────────────────────────────────────────────────

describe('POST /api/people/import — symmetric undelete', () => {

    it('returns existing row unchanged when it is NOT soft-deleted', async () => {
        const livePerson = {
            id:           'cuid-1',
            tmdbPersonId: 42,
            name:         'Alive Person',
            tmdbDeletedAt: null,
        };
        vi.mocked(prisma.person.findUnique).mockResolvedValue(livePerson as any);

        const req = new NextRequest(`${BASE}/api/people/import`, {
            method: 'POST',
            body:   JSON.stringify({ tmdbPersonId: 42 }),
        });
        const res = await importPersonRoute(req);

        expect(res.status).toBe(200);
        // Idempotent early-return path — no TMDb hit, no upsert.
        expect(getPersonDetails).not.toHaveBeenCalled();
        expect(prisma.person.upsert).not.toHaveBeenCalled();
    });

    it('falls through to TMDb fetch + upsert when row is soft-deleted', async () => {
        vi.mocked(prisma.person.findUnique).mockResolvedValue({
            id:           'cuid-1',
            tmdbPersonId: 42,
            name:         'Stale Deleted',
            tmdbDeletedAt: new Date('2026-05-01'),
        } as any);
        vi.mocked(getPersonDetails).mockResolvedValue({
            id:             42,
            name:           'Restored',
            external_ids:   {},
            also_known_as:  [],
        } as any);
        vi.mocked(getPersonCombinedCredits).mockResolvedValue({ cast: [], crew: [] } as any);
        vi.mocked(prisma.person.upsert).mockResolvedValue({
            id:            'cuid-1',
            tmdbPersonId:  42,
            name:          'Restored',
            tmdbDeletedAt: null,
        } as any);

        const req = new NextRequest(`${BASE}/api/people/import`, {
            method: 'POST',
            body:   JSON.stringify({ tmdbPersonId: 42 }),
        });
        const res = await importPersonRoute(req);

        expect(res.status).toBe(201);
        expect(getPersonDetails).toHaveBeenCalledWith(42);
        expect(prisma.person.upsert).toHaveBeenCalledTimes(1);
        const upsertArg = vi.mocked(prisma.person.upsert).mock.calls[0][0];
        // Symmetric undelete: update branch clears the flag for a recovered row.
        expect(upsertArg.update).toEqual({ tmdbDeletedAt: null });
    });
});

// ── lib/media-item-service.ts → fetchPeopleForMedia[Batch] ──────────────────

describe('fetchPeopleForMedia — filters soft-deleted persons from cast/crew', () => {

    it('passes person: { tmdbDeletedAt: null } relation filter to findMany', async () => {
        vi.mocked(prisma.personCredit.findMany).mockResolvedValue([]);

        await fetchPeopleForMedia(550, 'movie');

        expect(prisma.personCredit.findMany).toHaveBeenCalledTimes(1);
        const arg = vi.mocked(prisma.personCredit.findMany).mock.calls[0][0];
        expect(arg.where).toMatchObject({
            mediaId:   550,
            mediaType: 'movie',
            person:    { tmdbDeletedAt: null },
        });
        // Existing ordering preserved — tuple stability check.
        expect(arg.orderBy).toEqual({ createdAt: 'asc' });
    });
});

describe('fetchPeopleForMediaBatch — filters soft-deleted persons', () => {

    it('passes person: { tmdbDeletedAt: null } in the batched query', async () => {
        vi.mocked(prisma.personCredit.findMany).mockResolvedValue([]);

        await fetchPeopleForMediaBatch([
            { tmdbId: 550, mediaType: 'movie' },
            { tmdbId: 1399, mediaType: 'tv' },
        ]);

        const arg = vi.mocked(prisma.personCredit.findMany).mock.calls[0][0];
        expect(arg.where.person).toEqual({ tmdbDeletedAt: null });
        // Existing IN-clauses preserved alongside the new filter.
        expect(arg.where.mediaId).toEqual({ in: [550, 1399] });
        expect(arg.where.mediaType).toEqual({ in: ['movie', 'tv'] });
        expect(arg.orderBy).toEqual({ createdAt: 'asc' });
    });
});
