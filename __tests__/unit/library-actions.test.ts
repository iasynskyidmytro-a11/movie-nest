/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/hooks/use-toast', () => ({
    toast: vi.fn(),
}));

import {
    performLibraryAction,
    _resetInFlightForTests,
} from '@/lib/library-actions';
import { toast } from '@/hooks/use-toast';

const ARGS_ADD_TO_NEST = {
    tmdbId:       550,
    mediaType:    'movie' as const,
    title:        'Fight Club',
    toWishlist:   false,
    wasInLibrary: false,
};

beforeEach(() => {
    vi.clearAllMocks();
    _resetInFlightForTests();
});

afterEach(() => {
    _resetInFlightForTests();
});

// In-flight dedup is the F3 client-side belt-and-suspenders for double-click.
describe('performLibraryAction — in-flight dedup', () => {

    it('double-click for same libraryId fires only ONE fetch and resolves both callers identically', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:   true,
            json: async () => ({ id: 'um_cuid', tmdbId: 550 }),
        }) as Response);

        // Two synchronous calls (simulating a double-click before any await
        // resolves) — both must observe the same promise.
        const p1 = performLibraryAction(ARGS_ADD_TO_NEST);
        const p2 = performLibraryAction(ARGS_ADD_TO_NEST);

        const [r1, r2] = await Promise.all([p1, p2]);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(r1).toEqual({ ok: true });
        expect(r2).toEqual({ ok: true });
        // Toast fires once — not twice — because there's only one IIFE running.
        expect(toast).toHaveBeenCalledTimes(1);
    });

    it('AFTER first call settles, second call for same libraryId fires a new fetch', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:   true,
            json: async () => ({ id: 'um_cuid' }),
        }) as Response);

        await performLibraryAction(ARGS_ADD_TO_NEST);
        await performLibraryAction(ARGS_ADD_TO_NEST);

        // Dedup map cleared in `finally` → second call sees an empty slot
        // and proceeds normally. Important: dedup is for OVERLAPPING calls,
        // not "remember forever".
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('concurrent calls for DIFFERENT libraryIds fire separate fetches (no false dedup)', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:   true,
            json: async () => ({ id: 'um_cuid' }),
        }) as Response);

        const p1 = performLibraryAction({ ...ARGS_ADD_TO_NEST, tmdbId: 550 });
        const p2 = performLibraryAction({ ...ARGS_ADD_TO_NEST, tmdbId: 1399, mediaType: 'tv' });

        await Promise.all([p1, p2]);

        expect(fetchSpy).toHaveBeenCalledTimes(2);
        const urls = fetchSpy.mock.calls.map((c) => c[0]);
        // Both POSTs go to /api/movies (single-row add) — dedup keys by
        // libraryId, so movie/tv with different tmdbIds don't collide.
        expect(urls.filter((u) => u === '/api/movies')).toHaveLength(2);
    });

    it('on failure, both deduped callers see {ok:false} and dedup map is cleared', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:     false,
            status: 500,
            json:   async () => ({ error: 'boom' }),
        }) as Response);

        const p1 = performLibraryAction(ARGS_ADD_TO_NEST);
        const p2 = performLibraryAction(ARGS_ADD_TO_NEST);

        const [r1, r2] = await Promise.all([p1, p2]);

        expect(r1).toEqual({ ok: false });
        expect(r2).toEqual({ ok: false });
        // Single destructive toast — not two.
        expect(toast).toHaveBeenCalledTimes(1);
        expect(vi.mocked(toast)).toHaveBeenCalledWith(
            expect.objectContaining({ variant: 'destructive' }),
        );
        // One fetch from the dedup-collapsed parallel pair.
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // Dedup cleared on failure too — a real retry must be allowed.
        // Clear the spy counter to isolate the retry assertion.
        fetchSpy.mockClear();
        await performLibraryAction(ARGS_ADD_TO_NEST);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
});

// Sanity: end-to-end the wrapper still uses the right endpoints / methods.
describe('performLibraryAction — endpoint selection unchanged', () => {

    it('POST /api/movies when wasInLibrary=false (Add)', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:   true,
            json: async () => ({}),
        }) as Response);

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: false });

        const [url, init] = fetchSpy.mock.calls[0];
        expect(url).toBe('/api/movies');
        expect((init as RequestInit)?.method).toBe('POST');
    });

    it('PATCH /api/movies/<libraryId> when wasInLibrary=true (Move)', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:   true,
            json: async () => ({}),
        }) as Response);

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: true });

        const [url, init] = fetchSpy.mock.calls[0];
        expect(url).toBe('/api/movies/tmdb-movie-550');
        expect((init as RequestInit)?.method).toBe('PATCH');
    });
});

// A move (wasInLibrary=true) changes ONLY the bucket. inWatchList is the
// orthogonal watched/to-watch marker and must be preserved across a move —
// so the PATCH body must NOT include it (mirrors the dashboard single-move
// and bulk-move paths fixed in c08a983). First-add still defaults it true
// server-side at POST /api/movies, so the POST body legitimately omits it.
describe('performLibraryAction — move preserves inWatchList marker', () => {

    function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
        return JSON.parse((init?.body as string) ?? '{}');
    }

    it('move PATCH body sets inWishList but does NOT include inWatchList', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:   true,
            json: async () => ({}),
        }) as Response);

        // Move to Nest from a preview surface (Discover/Top/People/DeepDive/
        // Franchises) for a title already in the library.
        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: true, toWishlist: false });

        const body = bodyOf(fetchSpy.mock.calls[0][1] as RequestInit);
        expect(body.inWishList).toBe(false);
        expect('inWatchList' in body).toBe(false);
    });

    it('add POST body omits inWatchList too (server defaults it true on insert)', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => ({
            ok:   true,
            json: async () => ({}),
        }) as Response);

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: false, toWishlist: false });

        const body = bodyOf(fetchSpy.mock.calls[0][1] as RequestInit);
        expect(body.inWishList).toBe(false);
        expect('inWatchList' in body).toBe(false);
    });
});
