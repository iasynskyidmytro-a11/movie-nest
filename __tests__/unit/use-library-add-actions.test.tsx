/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';

// Only the toast and `fetch` are replaced. `lib/library-actions` under the
// hook is the real one, so a press goes hook -> action -> request as in the
// app. `fetch` is a list of answers (`serverAnswers`), one per request in the
// order the requests are sent; a request beyond the list is answered 500, and
// the tests compare the whole list of requests, so an extra one is seen.
vi.mock('@/hooks/use-toast', () => ({
    toast: vi.fn(),
}));

import { useLibraryAddActions } from '@/lib/use-library-add-actions';
import { _resetInFlightForTests } from '@/lib/library-actions';
import { toast } from '@/hooks/use-toast';
import type { MovieFromSearch } from '@/types/movie';
import type { TLibraryStatus } from '@/types/library-status';
import { requestsOf, serverAnswers, type Reply } from '../helpers/fetch-replies';
import { IN_NEST, IN_PLANNED, NOT_IN_LIBRARY } from '../helpers/media-fixtures';

const FIGHT_CLUB: MovieFromSearch = { id: 'tmdb-movie-550', tmdbId: 550,  mediaType: 'movie', title: 'Fight Club',      inWatchList: false, inWishList: false };
const THRONES:    MovieFromSearch = { id: 'tmdb-tv-1399',   tmdbId: 1399, mediaType: 'tv',    title: 'Game of Thrones', inWatchList: false, inWishList: false };

// An answer the test gives when it chooses to.
function later() {
    let answer!: (reply: Reply) => void;
    const promise = new Promise<Reply>((resolve) => { answer = resolve; });
    return { promise, answer };
}

const CREATED = { status: 200, body: { id: 'tmdb-movie-550', created: true } };
const DELETED = { status: 200, body: { ok: true } };
const REFUSED = { status: 500, body: { error: 'Failed' } };

// What the toast was asked to show. `action` is the "Undo" button; the toast
// calls its `onClick` when the user presses it.
type ShownToast = {
    title?:   unknown;
    variant?: string;
    action?:  { props: { onClick: () => void } };
};
const lastToast = () => vi.mocked(toast).mock.lastCall![0] as unknown as ShownToast;
const pressUndo = () => lastToast().action!.props.onClick();

// A card the way the app's surfaces build one: it keeps the status it shows,
// changes it at once on a press and hands back how to take that change back.
const onSuccess = vi.fn();

function useCard(initial: TLibraryStatus) {
    const [status, setStatus] = useState(initial);
    const actions = useLibraryAddActions({
        getStatus: () => status,
        applyOptimistic: (_movie, toWishlist) => {
            const previous = status;
            setStatus({ inNest: !toWishlist, inWishlist: toWishlist });
            return () => setStatus(previous);
        },
        onSuccess,
    });
    return { status, ...actions };
}

const cardShowing = (initial: TLibraryStatus) => renderHook(() => useCard(initial)).result;

beforeEach(() => {
    vi.clearAllMocks();
    _resetInFlightForTests();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('useLibraryAddActions - adding from a card', () => {

    it('shows the title in its list at once, before the server has answered, and keeps it there', async () => {
        const answer = later();
        serverAnswers(answer.promise);
        const card = cardShowing(NOT_IN_LIBRARY);

        let pressed!: Promise<void>;
        act(() => { pressed = card.current.handleAddToNest(FIGHT_CLUB); });
        expect(card.current.status).toEqual(IN_NEST);
        expect(onSuccess).not.toHaveBeenCalled();

        await act(async () => {
            answer.answer(CREATED);
            await pressed;
        });
        expect(card.current.status).toEqual(IN_NEST);
        expect(onSuccess).toHaveBeenCalledWith(FIGHT_CLUB, false);
        expect(lastToast().variant).toBeUndefined();
    });

    it.each([
        {
            press: 'Add to Nest for a film',
            add:   (card: ReturnType<typeof cardShowing>) => card.current.handleAddToNest(FIGHT_CLUB),
            body:  { id: 'tmdb-movie-550', mediaType: 'movie', type: 'movie', inWishList: false },
            shown: IN_NEST,
        },
        {
            press: 'Add to Planned for a series',
            add:   (card: ReturnType<typeof cardShowing>) => card.current.handleAddToWishlist(THRONES),
            body:  { id: 'tmdb-tv-1399', mediaType: 'tv', type: 'series', inWishList: true },
            shown: IN_PLANNED,
        },
    ])('$press asks the server for that title in that list', async ({ add, body, shown }) => {
        const fetchSpy = serverAnswers(CREATED);
        const card = cardShowing(NOT_IN_LIBRARY);

        await act(() => add(card));

        expect(requestsOf(fetchSpy)).toEqual([{ method: 'POST', url: '/api/movies', body }]);
        expect(card.current.status).toEqual(shown);
    });

    // A second add of a title the library has would change nothing on the
    // server, so a title in Planned has to be moved.
    it('moves a title that is already in Planned instead of adding it again', async () => {
        const fetchSpy = serverAnswers({ status: 200, body: { previousBucketEnteredAt: null } });
        const card = cardShowing(IN_PLANNED);

        await act(() => card.current.handleAddToNest(FIGHT_CLUB));

        expect(requestsOf(fetchSpy)).toEqual([
            { method: 'PATCH', url: '/api/movies/tmdb-movie-550', body: { inWishList: false } },
        ]);
        expect(card.current.status).toEqual(IN_NEST);
        expect(onSuccess).toHaveBeenCalledWith(FIGHT_CLUB, false);
    });

    it.each([
        { title: 'no TMDb id',            movie: { ...FIGHT_CLUB, tmdbId: null } },
        { title: 'an unknown media type', movie: { ...FIGHT_CLUB, mediaType: 'person' } },
    ])('changes nothing and sends nothing for a title with $title', async ({ movie }) => {
        const fetchSpy = serverAnswers();
        const card = cardShowing(NOT_IN_LIBRARY);

        await act(() => card.current.handleAddToNest(movie));

        expect(card.current.status).toEqual(NOT_IN_LIBRARY);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(onSuccess).not.toHaveBeenCalled();
    });

    it.todo('overlapping presses for one title leave the card in the state the server has');
});

describe('useLibraryAddActions - when the add does not go through', () => {

    it.each([
        { why: 'the server fails',              reply: REFUSED },
        { why: 'the session is no longer there', reply: { status: 401, body: { error: 'Not authenticated' } } },
        { why: 'the server cannot be reached',  reply: 'network-error' as const },
    ])('takes the change back and says so when $why', async ({ reply }) => {
        serverAnswers(reply);
        const card = cardShowing(NOT_IN_LIBRARY);

        await act(() => card.current.handleAddToNest(FIGHT_CLUB));

        expect(card.current.status).toEqual(NOT_IN_LIBRARY);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(lastToast().variant).toBe('destructive');
    });

    it('puts a title whose move was refused back in Planned, not outside the library', async () => {
        serverAnswers({ status: 404, body: { error: 'Not found' } });
        const card = cardShowing(IN_PLANNED);

        await act(() => card.current.handleAddToNest(FIGHT_CLUB));

        expect(card.current.status).toEqual(IN_PLANNED);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(lastToast().variant).toBe('destructive');
    });

    it('lets the same press go through after a failure', async () => {
        const fetchSpy = serverAnswers('network-error', CREATED);
        const card = cardShowing(NOT_IN_LIBRARY);

        await act(() => card.current.handleAddToNest(FIGHT_CLUB));
        await act(() => card.current.handleAddToNest(FIGHT_CLUB));

        expect(requestsOf(fetchSpy).map((r) => `${r.method} ${r.url}`)).toEqual(['POST /api/movies', 'POST /api/movies']);
        expect(card.current.status).toEqual(IN_NEST);
        expect(onSuccess).toHaveBeenCalledTimes(1);
        expect(lastToast().variant).toBeUndefined();
    });
});

describe('useLibraryAddActions - Undo from the toast', () => {

    it('takes the add back on the card only after the server has confirmed the Undo', async () => {
        const undone = later();
        const fetchSpy = serverAnswers(CREATED, undone.promise);
        const card = cardShowing(NOT_IN_LIBRARY);
        await act(() => card.current.handleAddToNest(FIGHT_CLUB));

        act(() => pressUndo());
        expect(requestsOf(fetchSpy)[1]).toEqual({ method: 'DELETE', url: '/api/movies/tmdb-movie-550' });
        expect(card.current.status).toEqual(IN_NEST);

        undone.answer(DELETED);
        await waitFor(() => expect(card.current.status).toEqual(NOT_IN_LIBRARY), { interval: 5 });
        // The library changed again, so the caller is told again.
        expect(onSuccess).toHaveBeenCalledTimes(2);
        expect(lastToast().variant).toBeUndefined();
    });

    it.each([
        { why: 'is refused',                 reply: REFUSED },
        { why: 'does not reach the server',  reply: 'network-error' as const },
    ])('keeps the title on the card when the Undo $why', async ({ reply }) => {
        serverAnswers(CREATED, reply);
        const card = cardShowing(NOT_IN_LIBRARY);
        await act(() => card.current.handleAddToNest(FIGHT_CLUB));

        act(() => pressUndo());
        await waitFor(() => expect(lastToast().variant).toBe('destructive'), { interval: 5 });

        expect(card.current.status).toEqual(IN_NEST);
        expect(onSuccess).toHaveBeenCalledTimes(1);
    });
});
