/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/hooks/use-toast', () => ({
    toast: vi.fn(),
}));

import {
    performLibraryAction,
    _resetInFlightForTests,
} from '@/lib/library-actions';
import { toast } from '@/hooks/use-toast';
import { requestsOf, serverAnswers } from '../helpers/fetch-replies';

const ARGS_ADD_TO_NEST = {
    tmdbId:       550,
    mediaType:    'movie' as const,
    title:        'Fight Club',
    toWishlist:   false,
    wasInLibrary: false,
};
const MOVE_TO_NEST = { ...ARGS_ADD_TO_NEST, wasInLibrary: true };

// The server is a list of answers (`serverAnswers`), one per request in the
// order the requests are sent. A request beyond the list is answered 500.
const ROW      = { id: 'tmdb-movie-550', title: 'Fight Club' };
// Done, with nothing in the answer that an Undo could be built on.
const DONE     = { status: 200 };
const CREATED  = { status: 200, body: { ...ROW, created: true } };
const DELETED  = { status: 200, body: { ok: true } };
const GONE     = { status: 404, body: { error: 'Not found' } };
const REFUSED  = { status: 500, body: { error: 'Failed' } };
const movedFrom = (previousBucketEnteredAt: string | null) => ({
    status: 200,
    body:   { ...ROW, previousBucketEnteredAt },
});

beforeEach(() => {
    vi.clearAllMocks();
    _resetInFlightForTests();
});

// In-flight dedup is the F3 client-side belt-and-suspenders for double-click.
describe('performLibraryAction — in-flight dedup', () => {

    it('double-click for same libraryId fires only ONE fetch and resolves both callers identically', async () => {
        const fetchSpy = serverAnswers(DONE);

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
        const fetchSpy = serverAnswers(DONE, DONE);

        await performLibraryAction(ARGS_ADD_TO_NEST);
        await performLibraryAction(ARGS_ADD_TO_NEST);

        // Dedup map cleared in `finally` → second call sees an empty slot
        // and proceeds normally. Important: dedup is for OVERLAPPING calls,
        // not "remember forever".
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('concurrent calls for DIFFERENT libraryIds fire separate fetches (no false dedup)', async () => {
        const fetchSpy = serverAnswers(DONE, DONE);

        const p1 = performLibraryAction({ ...ARGS_ADD_TO_NEST, tmdbId: 550 });
        const p2 = performLibraryAction({ ...ARGS_ADD_TO_NEST, tmdbId: 1399, mediaType: 'tv' });

        await Promise.all([p1, p2]);

        // Both POSTs go to /api/movies (single-row add) — dedup keys by
        // libraryId, so movie/tv with different tmdbIds don't collide.
        expect(requestsOf(fetchSpy).map((r) => r.url)).toEqual(['/api/movies', '/api/movies']);
    });

    it('on failure, both deduped callers see {ok:false} and dedup map is cleared', async () => {
        const fetchSpy = serverAnswers(REFUSED, REFUSED);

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
        const fetchSpy = serverAnswers(DONE);

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: false });

        expect(requestsOf(fetchSpy)[0]).toMatchObject({ method: 'POST', url: '/api/movies' });
    });

    it('PATCH /api/movies/<libraryId> when wasInLibrary=true (Move)', async () => {
        const fetchSpy = serverAnswers(DONE);

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: true });

        expect(requestsOf(fetchSpy)[0]).toMatchObject({ method: 'PATCH', url: '/api/movies/tmdb-movie-550' });
    });
});

// A move (wasInLibrary=true) changes ONLY the bucket. inWatchList is the
// orthogonal watched/to-watch marker and must be preserved across a move —
// so the PATCH body must NOT include it (mirrors the dashboard single-move
// and bulk-move paths fixed in c08a983). First-add still defaults it true
// server-side at POST /api/movies, so the POST body legitimately omits it.
describe('performLibraryAction — move preserves inWatchList marker', () => {

    it('move PATCH body sets inWishList but does NOT include inWatchList', async () => {
        const fetchSpy = serverAnswers(DONE);

        // Move to Nest from a preview surface (Discover/Top/People/DeepDive/
        // Franchises) for a title already in the library.
        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: true, toWishlist: false });

        const { body } = requestsOf(fetchSpy)[0];
        expect(body).toMatchObject({ inWishList: false });
        expect(body).not.toHaveProperty('inWatchList');
    });

    it('add POST body omits inWatchList too (server defaults it true on insert)', async () => {
        const fetchSpy = serverAnswers(DONE);

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, wasInLibrary: false, toWishlist: false });

        const { body } = requestsOf(fetchSpy)[0];
        expect(body).toMatchObject({ inWishList: false });
        expect(body).not.toHaveProperty('inWatchList');
    });
});

// ─── Undo ────────────────────────────────────────────────────────────────────
// What the toast was asked to show. `action` is the "Undo" button; the toast
// calls its `onClick` when the user presses it.
type ShownToast = {
    title?:   unknown;
    variant?: string;
    action?:  { props: { onClick: () => void } };
};
const lastToast = () => vi.mocked(toast).mock.lastCall![0] as unknown as ShownToast;
const pressUndo = (shown: ShownToast) => shown.action!.props.onClick();

// An Undo from the toast answers with a second toast; this waits for it.
async function toastAfterUndo(): Promise<ShownToast> {
    await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(2), { interval: 5 });
    return lastToast();
}

describe('performLibraryAction - Undo from the toast', () => {

    it('after an add the server created, Undo deletes that row and then tells the caller', async () => {
        const fetchSpy = serverAnswers(CREATED, DELETED);
        const onUndone = vi.fn();

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, onUndone });
        expect(onUndone).not.toHaveBeenCalled();
        pressUndo(lastToast());
        const told = await toastAfterUndo();

        expect(requestsOf(fetchSpy)).toEqual([
            expect.objectContaining({ method: 'POST', url: '/api/movies' }),
            { method: 'DELETE', url: '/api/movies/tmdb-movie-550' },
        ]);
        expect(onUndone).toHaveBeenCalledTimes(1);
        expect(told.title).toBe('Removed from Nest');
        expect(told.variant).toBeUndefined();
    });

    // `null` is a row that never had a date: it has to be sent as `null`,
    // because a body without the field makes the server stamp "now".
    it.each([
        { had: 'the date it had entered Planned', previous: '2026-03-04T05:06:07.000Z' },
        { had: 'no date at all',                  previous: null },
    ])('Undo of a move sends the title back to its list with what it had: $had', async ({ previous }) => {
        const fetchSpy = serverAnswers(movedFrom(previous), { status: 200, body: ROW });
        const onUndone = vi.fn();

        await performLibraryAction({ ...MOVE_TO_NEST, onUndone });
        pressUndo(lastToast());
        const told = await toastAfterUndo();

        expect(requestsOf(fetchSpy)).toEqual([
            { method: 'PATCH', url: '/api/movies/tmdb-movie-550', body: { inWishList: false } },
            { method: 'PATCH', url: '/api/movies/tmdb-movie-550', body: { inWishList: true, bucketEnteredAt: previous } },
        ]);
        expect(onUndone).toHaveBeenCalledTimes(1);
        expect(told.title).toBe('Returned to Planned');
        expect(told.variant).toBeUndefined();
    });

    // Undo may reverse only what this very request changed.
    it.each([
        { answer: 'an add that found the title there', args: ARGS_ADD_TO_NEST, reply: { status: 200, body: ROW } },
        { answer: 'a move that changed nothing',       args: MOVE_TO_NEST,     reply: { status: 200, body: ROW } },
        { answer: 'an answer that cannot be read',     args: ARGS_ADD_TO_NEST, reply: new Response('<html>', { status: 200 }) },
    ])('offers no Undo after $answer', async ({ args, reply }) => {
        serverAnswers(reply);

        const result = await performLibraryAction({ ...args, onUndone: vi.fn() });

        expect(result).toEqual({ ok: true });
        expect(lastToast().variant).toBeUndefined();
        expect(lastToast().action).toBeUndefined();
    });

    it('offers no Undo to a caller that gave no onUndone, even for a row the server created', async () => {
        serverAnswers(CREATED);

        await performLibraryAction(ARGS_ADD_TO_NEST);

        expect(lastToast().action).toBeUndefined();
    });

    it('an Undo that finds the row already gone counts as done', async () => {
        serverAnswers(CREATED, GONE);
        const onUndone = vi.fn();

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, onUndone });
        pressUndo(lastToast());
        const told = await toastAfterUndo();

        expect(onUndone).toHaveBeenCalledTimes(1);
        expect(told.variant).toBeUndefined();
    });

    // A move back needs the row: without it the title is in neither list,
    // which is not what the caller would show after `onUndone`.
    it.each([
        { undo: 'of an add is refused',                  args: ARGS_ADD_TO_NEST, first: CREATED,         second: REFUSED },
        { undo: 'of an add does not reach the server',   args: ARGS_ADD_TO_NEST, first: CREATED,         second: 'network-error' as const },
        { undo: 'of a move finds the row gone',          args: MOVE_TO_NEST,     first: movedFrom(null), second: GONE },
    ])('when the Undo $undo, the caller is not told and the user is', async ({ args, first, second }) => {
        const fetchSpy = serverAnswers(first, second);
        const onUndone = vi.fn();

        await performLibraryAction({ ...args, onUndone });
        pressUndo(lastToast());
        const told = await toastAfterUndo();

        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(onUndone).not.toHaveBeenCalled();
        expect(told).toMatchObject({ variant: 'destructive', title: "Couldn't undo" });
    });

    it('a second press of Undo sends nothing more', async () => {
        const fetchSpy = serverAnswers(CREATED, DELETED);
        const onUndone = vi.fn();

        await performLibraryAction({ ...ARGS_ADD_TO_NEST, onUndone });
        const added = lastToast();
        pressUndo(added);
        pressUndo(added);
        await toastAfterUndo();
        pressUndo(added);

        expect(requestsOf(fetchSpy).map((r) => r.method)).toEqual(['POST', 'DELETE']);
        expect(onUndone).toHaveBeenCalledTimes(1);
    });
});

// `silent`: the caller reports the outcome itself, so there is no toast and
// the Undo comes back as a function.
describe('performLibraryAction - silent, with the Undo handed to the caller', () => {

    it.each([
        { server: 'deleted the row',        reply: DELETED,                  confirmed: true  },
        { server: 'no longer had the row',  reply: GONE,                     confirmed: true  },
        { server: 'refused',                reply: REFUSED,                  confirmed: false },
        { server: 'could not be reached',   reply: 'network-error' as const, confirmed: false },
    ])('its Undo resolves to $confirmed when the server $server, and nothing is shown', async ({ reply, confirmed }) => {
        const fetchSpy = serverAnswers(CREATED, reply);
        const onUndone = vi.fn();

        const result = await performLibraryAction({ ...ARGS_ADD_TO_NEST, silent: true, onUndone });
        expect(result.ok).toBe(true);
        await expect(result.undo!()).resolves.toBe(confirmed);

        expect(requestsOf(fetchSpy)).toEqual([
            expect.objectContaining({ method: 'POST', url: '/api/movies' }),
            { method: 'DELETE', url: '/api/movies/tmdb-movie-550' },
        ]);
        expect(toast).not.toHaveBeenCalled();
        expect(onUndone).not.toHaveBeenCalled();
    });

    it('hands out no Undo for an add that found the title already there', async () => {
        serverAnswers({ status: 200, body: ROW });

        const result = await performLibraryAction({ ...ARGS_ADD_TO_NEST, silent: true });

        expect(result.ok).toBe(true);
        expect(result.undo).toBeUndefined();
        expect(toast).not.toHaveBeenCalled();
    });

    it('reports a refused add as not done, without a toast and without an Undo', async () => {
        serverAnswers(REFUSED);

        const result = await performLibraryAction({ ...ARGS_ADD_TO_NEST, silent: true });

        expect(result.ok).toBe(false);
        expect(result.undo).toBeUndefined();
        expect(toast).not.toHaveBeenCalled();
    });
});
