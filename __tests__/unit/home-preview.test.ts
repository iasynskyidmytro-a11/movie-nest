import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

// The catalogue is mocked: these tests never open a database connection.
// `user` and `userMedia` are there only to prove they are never asked.
vi.mock('@/lib/prisma', () => ({
    prisma: {
        mediaItem: { findMany: vi.fn() },
        user:      { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
        userMedia: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    },
}));

import { prisma } from '@/lib/prisma';
import {
    getHomePreview,
    resetHomePreviewForTests,
    HOME_PREVIEW_FRESH_MS,
    HOME_PREVIEW_RETRY_MS,
} from '@/lib/home-preview';

const findMany = vi.mocked(prisma.mediaItem.findMany);

const title = (name: string, extra: Record<string, unknown> = {}) =>
    ({ title: name, posterPath: `/${name}.jpg`, tmdbRating: 8.1, year: '1999', ...extra });

type Missing = 'revenue' | 'rating' | 'series' | 'cameron';

// Answers the four queries of one load by looking at what each one asks for.
function catalogue({ empty = false, without = [] as Missing[] } = {}) {
    findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) => {
        if (empty) return [];
        const where = args?.where ?? {};
        if ('tmdbId' in where) {
            // returned out of order and with most of the twelve missing
            return without.includes('cameron') ? [] : [title('Aliens', { tmdbId: 679 }), title('Titanic', { tmdbId: 597 }), title('Terminator 2', { tmdbId: 280 })];
        }
        if (where.mediaType === 'tv') return without.includes('series') ? [] : [title('Series A'), title('Series B')];
        if ('revenue' in where) return without.includes('revenue') ? [] : [title('Blockbuster 1'), title('Blockbuster 2')];
        return without.includes('rating') ? [] : [title('Classic 1'), title('Classic 2'), title('Classic 3')];
    }) as never);
}
const databaseDown = (message = "Can't reach database server at `db.internal:5432`") => {
    findMany.mockImplementation((async () => {
        const err = new Error(`\nInvalid \`prisma.mediaItem.findMany()\` invocation:\n\n\n${message}`);
        err.name = 'PrismaClientInitializationError';
        (err as Error & { errorCode?: string }).errorCode = 'P1001';
        throw err;
    }) as never);
};

let errorLog: MockInstance<typeof console.error>;
let warnLog: MockInstance<typeof console.warn>;
let infoLog: MockInstance<typeof console.info>;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-24T10:00:00Z'));
    resetHomePreviewForTests();
    findMany.mockReset();
    errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {});
    infoLog = vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('getHomePreview — what it returns', () => {
    it('returns the four lists', async () => {
        catalogue();
        const preview = await getHomePreview();
        expect(preview?.topByRevenue.map((m) => m.title)).toEqual(['Blockbuster 1', 'Blockbuster 2']);
        expect(preview?.topByRating.map((m) => m.title)).toEqual(['Classic 1', 'Classic 2', 'Classic 3']);
        expect(preview?.topSeries.map((m) => m.title)).toEqual(['Series A', 'Series B']);
    });

    it('puts the fixed list of films in display order and skips the ones the catalogue lacks', async () => {
        catalogue();
        const preview = await getHomePreview();
        expect(preview?.cameronOrdered.map((f) => f.tmdbId)).toEqual([280, 679, 597]);
    });

    it('reads only the shared catalogue, and only title, poster, rating and year', async () => {
        catalogue();
        await getHomePreview();
        expect(findMany).toHaveBeenCalledTimes(4);
        for (const [args] of findMany.mock.calls) {
            const select = Object.keys((args as { select: Record<string, boolean> }).select).sort();
            expect(['posterPath', 'title', 'tmdbRating', 'year']).toEqual(select.filter((k) => k !== 'tmdbId'));
        }
        for (const model of [prisma.user, prisma.userMedia]) {
            for (const fn of Object.values(model)) expect(fn).not.toHaveBeenCalled();
        }
    });
});

describe('getHomePreview — how often it asks the database', () => {
    it('normal operation: asks once and reuses the result for an hour', async () => {
        catalogue();
        for (let i = 0; i < 50; i++) await getHomePreview();
        expect(findMany).toHaveBeenCalledTimes(4);

        vi.advanceTimersByTime(HOME_PREVIEW_FRESH_MS - 1);
        await getHomePreview();
        expect(findMany).toHaveBeenCalledTimes(4);

        vi.advanceTimersByTime(2);
        await getHomePreview();
        expect(findMany).toHaveBeenCalledTimes(8);
    });

    it('lets concurrent requests share one load', async () => {
        catalogue();
        const all = await Promise.all(Array.from({ length: 10 }, () => getHomePreview()));
        expect(findMany).toHaveBeenCalledTimes(4);
        expect(new Set(all).size).toBe(1);
    });
});

describe('getHomePreview — database not reachable', () => {
    it('does not throw; with nothing remembered it returns null, so the block is hidden', async () => {
        databaseDown();
        await expect(getHomePreview()).resolves.toBeNull();
    });

    it('logs the failure with the error class and message, never a connection string', async () => {
        databaseDown("Can't reach database server at postgresql://app:supersecretpassword@db.internal:5432/movienest");
        await getHomePreview();
        expect(errorLog).toHaveBeenCalledTimes(1);
        const line = String(errorLog.mock.calls[0][0]);
        expect(line).toContain('[home-preview] could not load the catalogue preview');
        expect(line).toContain('"How it works" is hidden');
        expect(line).toContain('PrismaClientInitializationError');
        expect(line).toContain('P1001');
        expect(line).toContain("Can't reach database server");
        expect(line).not.toContain('supersecretpassword');
        expect(line).not.toContain('postgresql://');
    });

    it('does not hammer a database that is down: the next attempt comes after 30 seconds', async () => {
        databaseDown();
        await getHomePreview();
        const afterFirst = findMany.mock.calls.length;
        for (let i = 0; i < 20; i++) expect(await getHomePreview()).toBeNull();
        expect(findMany.mock.calls.length).toBe(afterFirst);

        vi.advanceTimersByTime(HOME_PREVIEW_RETRY_MS + 1);
        await getHomePreview();
        expect(findMany.mock.calls.length).toBeGreaterThan(afterFirst);
    });

    it('keeps reporting a database that stays down: one log line per attempt', async () => {
        databaseDown();
        for (let attempt = 1; attempt <= 3; attempt++) {
            await getHomePreview();
            vi.advanceTimersByTime(HOME_PREVIEW_RETRY_MS + 1);
        }
        expect(errorLog).toHaveBeenCalledTimes(3);
        expect(String(errorLog.mock.calls[2][0])).toContain('attempt 3');
    });

    it('brings the block back by itself once the database answers - no restart, no rebuild', async () => {
        databaseDown();
        expect(await getHomePreview()).toBeNull();

        catalogue();
        // still inside the 30 seconds: no new attempt yet
        expect(await getHomePreview()).toBeNull();

        vi.advanceTimersByTime(HOME_PREVIEW_RETRY_MS + 1);
        expect((await getHomePreview())?.topByRating).toHaveLength(3);
        expect(infoLog).toHaveBeenCalledWith(expect.stringContaining('reachable again after 1 failed attempt'));
    });

    it('does not lose what it already has when a refresh fails', async () => {
        catalogue();
        const good = await getHomePreview();
        expect(good).not.toBeNull();

        databaseDown();
        vi.advanceTimersByTime(HOME_PREVIEW_FRESH_MS + 1);
        expect(await getHomePreview()).toBe(good);
        expect(String(errorLog.mock.calls[0][0])).toContain('showing the last complete result');

        // ...and keeps it through every further failed attempt
        for (let i = 0; i < 3; i++) {
            vi.advanceTimersByTime(HOME_PREVIEW_RETRY_MS + 1);
            expect(await getHomePreview()).toBe(good);
        }
        expect(errorLog).toHaveBeenCalledTimes(4);

        // back to a fresh result once the database answers again
        catalogue();
        vi.advanceTimersByTime(HOME_PREVIEW_RETRY_MS + 1);
        const fresh = await getHomePreview();
        expect(fresh).not.toBe(good);
        expect(fresh?.topByRating).toHaveLength(3);
    });
});

describe('getHomePreview — empty or incomplete catalogue', () => {
    it('returns null for an empty catalogue, without reporting an error', async () => {
        catalogue({ empty: true });
        await expect(getHomePreview()).resolves.toBeNull();
        expect(errorLog).not.toHaveBeenCalled();
    });

    it.each<[string, Missing]>([
        ['the top-grossing movies', 'revenue'],
        ['the top-rated movies', 'rating'],
        ['the series', 'series'],
        ['the fixed list of films', 'cameron'],
    ])('returns null when one list is empty: %s', async (_label, missing) => {
        catalogue({ without: [missing] });
        await expect(getHomePreview()).resolves.toBeNull();
    });

    it('says once which lists are missing, not on every attempt', async () => {
        catalogue({ without: ['series'] });
        for (let i = 0; i < 3; i++) {
            await getHomePreview();
            vi.advanceTimersByTime(HOME_PREVIEW_RETRY_MS + 1);
        }
        expect(warnLog).toHaveBeenCalledTimes(1);
        expect(String(warnLog.mock.calls[0][0])).toContain('topSeries');
    });

    it('does not keep "nothing" for an hour: it looks again after 30 seconds and the block returns', async () => {
        catalogue({ empty: true });
        expect(await getHomePreview()).toBeNull();
        expect(await getHomePreview()).toBeNull();
        expect(findMany).toHaveBeenCalledTimes(4);

        catalogue();
        vi.advanceTimersByTime(HOME_PREVIEW_RETRY_MS + 1);
        expect((await getHomePreview())?.topByRating).toHaveLength(3);
        expect(infoLog).toHaveBeenCalledWith(expect.stringContaining('complete again'));
    });

    it('an incomplete refresh does not replace a complete result already in memory', async () => {
        catalogue();
        const good = await getHomePreview();

        catalogue({ without: ['series', 'cameron'] });
        vi.advanceTimersByTime(HOME_PREVIEW_FRESH_MS + 1);
        expect(await getHomePreview()).toBe(good);
    });
});
