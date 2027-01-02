/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { MovieFromSearch } from '@/types/movie';

// The extras of the open title - where to watch, the frames, whether its
// franchise shows - when somebody moves through a list: each is a request that
// may reach TMDb, so a title that is only passed must not send them, and the one
// the user stops at must. A request that is still on its way when its title is left
// is aborted: it would keep one of the few connections that a browser has.

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('@/contexts/deep-dive-context', () => ({ useDeepDive: () => ({ push: () => {} }) }));
vi.mock('@/lib/region-detect-once', () => ({
  runRegionDetectionOnce: async (_storage: unknown, _detect: unknown, save: (region: string) => Promise<void>) => {
    if (server.asksForRegion) await save('UA');
  },
}));
// The pane lets the old title fade out before it draws the new one; here the new
// one is drawn at once.
vi.mock('framer-motion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('framer-motion')>()),
  AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { MediaDetails } from '@/components/media-details';

type Kind = 'watch' | 'frames' | 'franchise';
const server = {
  asked:  [] as { kind: Kind; id: number; signal?: AbortSignal | null }[],
  // The titles whose extras wait for `answer`.
  holds:  new Set<number>(),
  held:   new Map<number, (() => void)[]>(),
  // The titles whose answer is on its way already when the request is aborted.
  late:   new Set<number>(),
  // The titles whose frames cannot be had.
  fails:  new Set<number>(),
  // The changes that the pane saves. They wait for nothing.
  saved:  [] as { url: string; signal?: AbortSignal | null }[],
  asksForRegion: false,
};

// Vitest does not stop a test that ran out of time, and React keeps one queue of
// `act` for the whole file: a step left open there keeps the next tests from drawing.
let over = false;
let running: Promise<void> = Promise.resolve();
const step = (work: () => Promise<void>) => {
  if (over) throw new Error('The test is over.');
  running = (async () => { await act(work); })();
  return running;
};

const askedFor = (kind: Kind) => server.asked.filter((r) => r.kind === kind).map((r) => r.id);
const everything = () => server.asked.map((r) => `${r.kind} ${r.id}`).sort();
const answer   = (id: number) => step(async () => { server.held.get(id)!.forEach((go) => go()); });
const onTheWay = (id: number) => server.asked.filter((r) => r.id === id && !r.signal?.aborted).map((r) => r.kind).sort();

const film = (id: number) => ({
  id: `tmdb-movie-${id}`, tmdbId: id, mediaType: 'movie', title: `Film ${id}`,
  backdropPath: `/own-${id}.jpg`, collectionJson: { id, name: 'A Collection' },
}) as unknown as MovieFromSearch;

// The pages keep their answers until a reload, so no two tests share a title.
let used = 0;
const titles = (count: number) => Array.from({ length: count }, () => ++used);

const pass = (ms: number) => step(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function openPane(id: number, showActions = true) {
  const pane = render(<MediaDetails item={film(id)} showActions={showActions} />);
  await pass(1);
  return (next: number) => { pane.rerender(<MediaDetails item={film(next)} showActions={showActions} />); };
}
const EVERY_KIND = ['frames', 'franchise', 'watch'];

beforeEach(() => {
  over = false;
  vi.useFakeTimers();
  Object.assign(server, { asked: [], holds: new Set(), held: new Map(), late: new Set(), fails: new Set(), saved: [], asksForRegion: false });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const signal = init?.signal;
    signal?.throwIfAborted();
    if (init?.method === 'PATCH') {
      server.saved.push({ url, signal });
      await new Promise((done) => setTimeout(done, 500));
      return Response.json({});
    }
    const kind: Kind = url.endsWith('/watch-providers') ? 'watch' : url.endsWith('/backdrops') ? 'frames' : 'franchise';
    const id = Number(/\/(\d+)/.exec(url)![1]);
    server.asked.push({ kind, id, signal });
    if (server.holds.has(id)) {
      await new Promise<void>((go, stop) => {
        server.held.set(id, [...(server.held.get(id) ?? []), go]);
        if (!server.late.has(id)) signal?.addEventListener('abort', () => stop(signal.reason as Error));
      });
    }
    if (kind === 'watch') return Response.json({ region: 'UA', providers: { link: `https://example.test/${id}` } });
    if (kind === 'franchise') return Response.json({ parts: [{}, {}] });
    if (server.fails.has(id)) return new Response('{}', { status: 502 });
    return Response.json({ backdrops: [1, 2, 3, 4].map((n) => ({ filePath: `/${id}-${n}.jpg`, iso639_1: null })) });
  }));
});
afterEach(async () => {
  over = true;
  await running.catch(() => {});
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const watchLink  = () => screen.queryByRole('link', { name: /Open watch options/ })?.getAttribute('href') ?? null;
const framesCard = () => screen.getByRole('button', { name: /frames/i }).getAttribute('aria-label');

describe('the extras of the open title', () => {
  it('are asked for at once when a title is opened after a rest', async () => {
    const [first, second] = titles(2);
    const open = await openPane(first);
    expect(everything()).toEqual([`franchise ${first}`, `frames ${first}`, `watch ${first}`].sort());

    await pass(1000);
    server.asked = [];
    open(second);
    await pass(1);

    expect(everything()).toEqual([`franchise ${second}`, `frames ${second}`, `watch ${second}`].sort());
  });

  // The rest after each title, in milliseconds, over and over. A key that is held
  // repeats faster than here, but every title draws the whole pane, in real time.
  it.each([
    ['an arrow key is held',             [100]],
    ['the key is pressed twice a second', [500]],
    ['it is pressed twice, then not for a second', [60, 1010]],
  ])('are asked for one title a second at most, and for the last one, when %s', async (_, rests) => {
    const list = titles(1 + Math.ceil(12_000 / (rests.reduce((a, b) => a + b) / rests.length)));
    const start = performance.now();
    const open = await openPane(list[0]);

    for (const [i, id] of list.slice(1).entries()) {
      open(id);
      // The title itself never waits.
      expect(screen.getAllByText(`Film ${id}`).length).toBeGreaterThan(0);
      await pass(rests[i % rests.length]);
    }
    const last = list.at(-1)!;
    await pass(1000);

    const asked = new Set(server.asked.map((r) => r.id));
    expect(asked.size).toBeLessThanOrEqual(1 + Math.ceil((performance.now() - start) / 1000));
    expect(server.asked.length).toBeLessThanOrEqual(3 * asked.size);
    expect([askedFor('watch').at(-1), askedFor('frames').at(-1), askedFor('franchise').at(-1)]).toEqual([last, last, last]);
    expect(watchLink()).toBe(`https://example.test/${last}`);
    expect(framesCard()).toBe('Open the frames (5)');
    expect(screen.getAllByText('Franchise').length).toBeGreaterThan(0);
  });

  it('show without a wait for a title that has them already', async () => {
    const [known, other] = titles(2);
    const open = await openPane(known);
    await pass(1000);
    open(other);
    await pass(10);
    server.asked = [];

    open(known);
    await pass(0);

    expect([watchLink(), framesCard()]).toEqual([`https://example.test/${known}`, 'Open the frames (5)']);
    expect(server.asked).toEqual([]);
  });

  it('leave out where to watch in a pane that does not show it', async () => {
    const [id] = titles(1);
    await openPane(id, false);
    await pass(1000);

    expect(server.asked.map((r) => r.kind).sort()).toEqual(['frames', 'franchise']);
  });
});

describe('the extras still on their way', () => {
  it('are aborted when another title is opened, and only those', async () => {
    const [before, now] = titles(2);
    server.holds = new Set([before, now]);
    const open = await openPane(before);
    await pass(1000);
    expect(onTheWay(before)).toEqual(EVERY_KIND);

    open(now);
    await pass(1);

    expect(onTheWay(before)).toEqual([]);
    expect(onTheWay(now)).toEqual(EVERY_KIND);
    await answer(now);
    expect([watchLink(), framesCard()]).toEqual([`https://example.test/${now}`, 'Open the frames (5)']);
    expect(screen.getAllByText('Franchise').length).toBeGreaterThan(0);
  });

  it('are aborted when the pane goes', async () => {
    const [id] = titles(1);
    server.holds = new Set([id]);
    await openPane(id);
    expect(onTheWay(id)).toEqual(EVERY_KIND);

    cleanup();

    expect(onTheWay(id)).toEqual([]);
  });

  it.each([
    ['at once',                                  10],
    ['after the other title has asked for its own', 1000],
  ])('are asked for anew when the title is opened again %s, and the abort is no failure', async (_, rest) => {
    const [left, other] = titles(2);
    server.holds = new Set([left]);
    const errors = vi.spyOn(console, 'error');
    const open = await openPane(left);
    open(other);
    await pass(rest);

    open(left);
    await pass(0);
    // The words of a card that is loading, not of one that failed.
    expect(framesCard()).toBe('Open the frames');
    await pass(1000);
    expect(onTheWay(left)).toEqual(EVERY_KIND);
    await answer(left);

    expect([watchLink(), framesCard()]).toEqual([`https://example.test/${left}`, 'Open the frames (5)']);
    expect(errors).not.toHaveBeenCalled();
  });

  it('change nothing in the title open now when they come after all', async () => {
    const [before, now] = titles(2);
    server.holds = new Set([before, now]);
    server.late = new Set([before]);
    const open = await openPane(before);
    await pass(1000);
    open(now);
    await pass(1);

    await answer(before);
    await pass(1000);

    expect([watchLink(), framesCard()]).toEqual([null, 'Open the frames']);
    expect(screen.queryByText('Franchise')).toBeNull();
    expect(askedFor('frames')).toEqual([before, now]);
  });

  it('are not the changes that the user makes, nor the region of the account: those go through', async () => {
    const [before, now] = titles(2);
    server.holds = new Set([before]);
    server.asksForRegion = true;
    const open = await openPane(before);
    fireEvent.click(screen.getAllByRole('button', { name: /watchlist/i })[0]);
    expect(server.saved.map((r) => r.url)).toEqual(['/api/account/region', `/api/movies/tmdb-movie-${before}`]);

    open(now);
    await pass(1000);
    await pass(500);

    expect(server.saved.filter((r) => r.signal)).toEqual([]);
    // The region was saved after the title had been left: nobody waits for its answer.
    expect(askedFor('watch')).toEqual([now]);
  });
});

describe('the frames of the open title', () => {
  it('are asked for once, also when the answer for the title before comes late', async () => {
    const [before, now] = titles(2);
    server.holds = new Set([before, now]);
    server.late = new Set([before]);
    const open = await openPane(before);
    await pass(1000);
    open(now);
    await pass(1);
    expect(askedFor('frames')).toEqual([before, now]);

    await answer(before);
    await pass(1000);
    expect(askedFor('frames')).toEqual([before, now]);

    await answer(now);
    expect(framesCard()).toBe('Open the frames (5)');
  });

  it('are asked for again when a title whose frames failed is opened again', async () => {
    const [failed, other] = titles(2);
    server.fails = new Set([failed]);
    const open = await openPane(failed);
    expect(framesCard()).toBe('Could not load the frames - try again');

    // Passed too quickly to ask for anything of its own.
    open(other);
    await pass(10);
    server.fails = new Set();
    open(failed);
    await pass(1000);

    expect(askedFor('frames')).toEqual([failed, failed]);
    expect(framesCard()).toBe('Open the frames (5)');
  });
});

describe('the chip of the top', () => {
  it.each([
    ['a film of the first year of Top Rated', 'movie', '1950', 'Top 10 of 1950'],
    ['a film before it',                      'movie', '1949', null],
    ['a series of the 1960s',                 'tv',    '1969', 'Top 10 of 1960s'],
    ['a series of the 1950s',                 'tv',    '1959', null],
  ])('%s', async (_, mediaType, year, label) => {
    const [id] = titles(1);
    render(<MediaDetails item={{ ...film(id), mediaType, year } as unknown as MovieFromSearch} />);
    await pass(1);

    // Drawn twice, for a wide pane and for a narrow one; the CSS shows one of them.
    expect(screen.queryAllByRole('button', { name: /^Show top 10/ })[0]?.textContent ?? null).toBe(label);
  });
});
