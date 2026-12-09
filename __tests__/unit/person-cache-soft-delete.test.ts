import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Module mocks (hoisted) ───────────────────────────────────────────────────

vi.mock('@/lib/prisma', () => ({
    prisma: {
        person: {
            findUnique: vi.fn(),
            update:     vi.fn(),
            updateMany: vi.fn(),
        },
        personCredit: {
            deleteMany: vi.fn(),
            createMany: vi.fn(),
        },
        // refreshPersonCache wraps the writes in a single $transaction(...) — we
        // capture the operations array but don't try to model Prisma's actual
        // execution semantics. Tests assert what was queued.
        $transaction: vi.fn().mockImplementation((ops: unknown[]) => Promise.resolve(ops)),
    },
}));

// importOriginal preserves the real `TmdbHttpError` class — the call site
// branches on `error instanceof TmdbHttpError`, so the mock factory must
// keep the same constructor object available to `lib/person-cache.ts`.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/lib/tmdb')>(),
    getPersonDetails:         vi.fn(),
    getPersonCombinedCredits: vi.fn(),
}));

import { refreshPersonCache } from '@/lib/person-cache';
import { prisma } from '@/lib/prisma';
import {
    getPersonDetails,
    getPersonCombinedCredits,
    TmdbHttpError,
} from '@/lib/tmdb';

const VALID_DETAILS = {
    id:                     42,
    name:                   'Test Person',
    original_name:          null,
    profile_path:           null,
    known_for_department:   'Acting',
    gender:                 1,
    birthday:               null,
    deathday:               null,
    place_of_birth:         null,
    biography:              null,
    popularity:             4.2,
    external_ids:           { imdb_id: null },
    also_known_as:          [],
};
const VALID_CREDITS = { cast: [], crew: [] };

beforeEach(() => {
    vi.clearAllMocks();
});

describe('refreshPersonCache — TMDb 404 → soft-delete', () => {

    it('sets tmdbDeletedAt when getPersonDetails returns 404', async () => {
        vi.mocked(getPersonDetails).mockRejectedValue(
            new TmdbHttpError(404, '/person/42'),
        );
        // Combined credits resolves cleanly — but the Promise.all will reject on
        // the first error anyway. Still good to mock so the helper doesn't crash
        // on an unexpected undefined.
        vi.mocked(getPersonCombinedCredits).mockResolvedValue(VALID_CREDITS);

        await refreshPersonCache(42);

        // Soft-delete write: updateMany so a missing row is a safe no-op rather
        // than throwing P2025.
        expect(prisma.person.updateMany).toHaveBeenCalledTimes(1);
        const updateArg = vi.mocked(prisma.person.updateMany).mock.calls[0][0];
        expect(updateArg.where).toEqual({ tmdbPersonId: 42 });
        expect(updateArg.data.tmdbDeletedAt).toBeInstanceOf(Date);

        // Refresh transaction must NOT run on the 404 path — there's no fresh
        // data to write.
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.person.update).not.toHaveBeenCalled();
    });

    it('sets tmdbDeletedAt when getPersonCombinedCredits returns 404', async () => {
        vi.mocked(getPersonDetails).mockResolvedValue(VALID_DETAILS);
        vi.mocked(getPersonCombinedCredits).mockRejectedValue(
            new TmdbHttpError(404, '/person/42'),
        );

        await refreshPersonCache(42);

        expect(prisma.person.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });
});

describe('refreshPersonCache — successful refresh clears tmdbDeletedAt', () => {

    it('symmetric undelete: 200 path includes tmdbDeletedAt: null in the update payload', async () => {
        vi.mocked(getPersonDetails).mockResolvedValue(VALID_DETAILS);
        vi.mocked(getPersonCombinedCredits).mockResolvedValue(VALID_CREDITS);
        vi.mocked(prisma.person.findUnique).mockResolvedValue({ id: 'cuid-42' } as any);

        await refreshPersonCache(42);

        // Transaction queued exactly one person.update with tmdbDeletedAt: null
        // alongside the fresh details. Mirrors refreshMediaItem's Amendment 2
        // invariant: every 200 path writes null regardless of prior state.
        expect(prisma.person.update).toHaveBeenCalledTimes(1);
        const updateArg = vi.mocked(prisma.person.update).mock.calls[0][0];
        expect(updateArg.where).toEqual({ tmdbPersonId: 42 });
        expect(updateArg.data.tmdbDeletedAt).toBeNull();
        // Existing transaction structure preserved (details + wipe + insert).
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.personCredit.deleteMany).toHaveBeenCalledTimes(1);
        expect(prisma.personCredit.createMany).toHaveBeenCalledTimes(1);
        // No soft-delete write on the success path.
        expect(prisma.person.updateMany).not.toHaveBeenCalled();
    });
});

describe('refreshPersonCache — transient errors do NOT soft-delete', () => {

    it('5xx: leaves tmdbDeletedAt untouched, just logs', async () => {
        vi.mocked(getPersonDetails).mockRejectedValue(
            new Error('TMDb request failed: 502'),
        );
        vi.mocked(getPersonCombinedCredits).mockResolvedValue(VALID_CREDITS);

        // Spy on console.error so we can assert the log without printing it.
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        errSpy.mockRestore();

        expect(prisma.person.updateMany).not.toHaveBeenCalled();
        expect(prisma.person.update).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('network error: does not soft-delete', async () => {
        vi.mocked(getPersonDetails).mockRejectedValue(new TypeError('fetch failed'));
        vi.mocked(getPersonCombinedCredits).mockResolvedValue(VALID_CREDITS);

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        errSpy.mockRestore();

        expect(prisma.person.updateMany).not.toHaveBeenCalled();
    });

    it('401 (auth error is not deletion): does not soft-delete', async () => {
        vi.mocked(getPersonDetails).mockRejectedValue(
            new Error('TMDb request failed: 401'),
        );
        vi.mocked(getPersonCombinedCredits).mockResolvedValue(VALID_CREDITS);

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        errSpy.mockRestore();

        expect(prisma.person.updateMany).not.toHaveBeenCalled();
    });
});

describe('refreshPersonCache — non-existent Person row (cache miss safety)', () => {

    it('does not run the transaction when person row is missing', async () => {
        vi.mocked(getPersonDetails).mockResolvedValue(VALID_DETAILS);
        vi.mocked(getPersonCombinedCredits).mockResolvedValue(VALID_CREDITS);
        vi.mocked(prisma.person.findUnique).mockResolvedValue(null);

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        warnSpy.mockRestore();

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.person.update).not.toHaveBeenCalled();
    });
});
