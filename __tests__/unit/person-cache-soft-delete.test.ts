import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    TmdbTimeoutError,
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
const VALID_CREDITS = { id: 42, cast: [], crew: [] };

beforeEach(() => {
    vi.clearAllMocks();
    // Unless a test says otherwise: TMDb answers both calls.
    vi.mocked(getPersonDetails).mockResolvedValue(VALID_DETAILS);
    vi.mocked(getPersonCombinedCredits).mockResolvedValue(VALID_CREDITS);
});

describe('refreshPersonCache — TMDb 404 → soft-delete', () => {

    it('sets tmdbDeletedAt when getPersonDetails returns 404', async () => {
        vi.mocked(getPersonDetails).mockRejectedValue(new TmdbHttpError(404, '/person/42'));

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
        vi.mocked(getPersonCombinedCredits).mockRejectedValue(new TmdbHttpError(404, '/person/42/combined_credits'));

        await refreshPersonCache(42);

        expect(prisma.person.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });
});

describe('refreshPersonCache - the soft-delete itself fails', () => {
    const FAILED = Object.assign(new Error("Can't reach database server at `FAKE_HOST:5432`"), { name: 'PrismaClientInitializationError' });

    it('a caller that does not wait: one line in the log, and no unhandled rejection; the next refresh runs anew', async () => {
        vi.mocked(getPersonDetails).mockRejectedValue(new TmdbHttpError(404, '/person/42'));
        vi.mocked(prisma.person.updateMany).mockRejectedValueOnce(FAILED);
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        void refreshPersonCache(42);
        await new Promise((resolve) => setTimeout(resolve, 20));

        const logged = errSpy.mock.calls.map((call) => call.map(String));
        errSpy.mockRestore();
        process.off('unhandledRejection', unhandled);
        expect(unhandled).not.toHaveBeenCalled();
        expect(logged).toEqual([['Failed to mark person 42 as deleted: PrismaClientInitializationError P1001 - the database server cannot be reached']]);
        await expect(refreshPersonCache(42)).resolves.toBeUndefined();
        expect(prisma.person.updateMany).toHaveBeenCalledTimes(2);
    });

    it('a caller that waits is told', async () => {
        vi.mocked(getPersonDetails).mockRejectedValue(new TmdbHttpError(404, '/person/42'));
        vi.mocked(prisma.person.updateMany).mockRejectedValueOnce(FAILED);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        await expect(refreshPersonCache(42)).rejects.toBe(FAILED);
        errSpy.mockRestore();
    });
});

describe('refreshPersonCache — successful refresh clears tmdbDeletedAt', () => {

    it('symmetric undelete: 200 path includes tmdbDeletedAt: null in the update payload', async () => {
        const row = { id: 'cuid-42', personCredits: [] };
        vi.mocked(prisma.person.findUnique, { partial: true }).mockResolvedValue(row);

        await refreshPersonCache(42);

        // Transaction queued exactly one person.update with tmdbDeletedAt: null
        // alongside the fresh details. As in refreshMediaItem, every 200 path
        // writes null regardless of prior state.
        expect(prisma.person.update).toHaveBeenCalledTimes(1);
        const updateArg = vi.mocked(prisma.person.update).mock.calls[0][0];
        expect(updateArg.where).toEqual({ tmdbPersonId: 42 });
        expect(updateArg.data.tmdbDeletedAt).toBeNull();
        // The transaction holds details + wipe + insert.
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.personCredit.deleteMany).toHaveBeenCalledTimes(1);
        expect(prisma.personCredit.createMany).toHaveBeenCalledTimes(1);
        // No soft-delete write on the success path.
        expect(prisma.person.updateMany).not.toHaveBeenCalled();
    });
});

describe('refreshPersonCache — transient errors do NOT soft-delete', () => {

    // TMDb's own error class with a status, as the client throws it: only a
    // 404 means the person is gone. A plain Error would pass even if the
    // code stopped looking at the status.
    it.each([401, 429, 500, 503])('TMDb answers %i: tmdbDeletedAt is left alone, nothing is written, the failure is logged', async (status) => {
        vi.mocked(getPersonDetails).mockRejectedValue(new TmdbHttpError(status, '/person/42'));

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        const logged = errSpy.mock.calls.length;
        errSpy.mockRestore();

        expect(prisma.person.updateMany).not.toHaveBeenCalled();
        expect(prisma.person.update).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(logged).toBeGreaterThan(0);
    });

    it.each([
        ['network error',              new TypeError('fetch failed')],
        ['no answer from TMDb in time', new TmdbTimeoutError(15_000, '/person/42')],
    ])('%s: does not soft-delete, moves no sync date', async (_what, failure) => {
        vi.mocked(getPersonDetails).mockRejectedValue(failure);

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        errSpy.mockRestore();

        expect(prisma.person.updateMany).not.toHaveBeenCalled();
        expect(prisma.person.update).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });
});

describe('refreshPersonCache - an answer that is not about the person', () => {

    it.each([
        ['another person', { ...VALID_DETAILS, id: 43 }],
        ['an empty name',  { ...VALID_DETAILS, name: ' ' }],
    ])('%s: the stored details and filmography stay, no date moves, the failure is logged', async (_what, details) => {
        vi.mocked(prisma.person.findUnique, { partial: true }).mockResolvedValue({ id: 'cuid-42' });
        vi.mocked(getPersonDetails).mockResolvedValue(details);

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        const logged = errSpy.mock.calls.length;
        errSpy.mockRestore();

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.personCredit.deleteMany).not.toHaveBeenCalled();
        expect(prisma.person.update).not.toHaveBeenCalled();
        expect(prisma.person.updateMany).not.toHaveBeenCalled();
        expect(logged).toBe(1);
    });
});

describe('refreshPersonCache — non-existent Person row (cache miss safety)', () => {

    it('does not run the transaction when person row is missing', async () => {
        vi.mocked(prisma.person.findUnique).mockResolvedValue(null);

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await refreshPersonCache(42);
        warnSpy.mockRestore();

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.person.update).not.toHaveBeenCalled();
    });
});
