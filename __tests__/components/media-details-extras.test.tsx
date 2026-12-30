/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { MovieFromSearch } from '@/types/movie';

// The extras of the open title - where to watch, the frames, whether its
// franchise shows - when somebody moves through a list: each is a request that
// may reach TMDb, so a title that is only passed must not send them, and the one
// the user stops at must.

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('@/contexts/deep-dive-context', () => ({ useDeepDive: () => ({ push: () => {} }) }));
vi.mock('@/lib/region-detect-once', () => ({ runRegionDetectionOnce: async () => {} }));
// The pane lets the old title fade out before it draws the new one; here the new
// one is drawn at once.
vi.mock('framer-motion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('framer-motion')>()),
  AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { MediaDetails } from '@/components/media-details';

type Kind = 'watch' | 'frames' | 'franchise';
const server = {
  asked:  [] as { kind: Kind; id: number }[],
  // The titles whose frames wait for `answer`.
  holds:  new Set<number>(),
  held:   new Map<number, () => void>(),
  // The titles whose frames cannot be had.
  fails:  new Set<number>(),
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
const answer   = (id: number) => step(async () => { server.held.get(id)!(); });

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

beforeEach(() => {
  over = false;
  vi.useFakeTimers();
  Object.assign(server, { asked: [], holds: new Set(), held: new Map(), fails: new Set() });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const kind: Kind = url.endsWith('/watch-providers') ? 'watch' : url.endsWith('/backdrops') ? 'frames' : 'franchise';
    const id = Number(/\/(\d+)/.exec(url)![1]);
    server.asked.push({ kind, id });
    if (kind === 'watch') return Response.json({ region: 'UA', providers: { link: `https://example.test/${id}` } });
    if (kind === 'franchise') return Response.json({ parts: [{}, {}] });
    if (server.holds.has(id)) await new Promise<void>((go) => server.held.set(id, go));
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

describe('the frames of the open title', () => {
  it('are asked for once, also when the answer for the title before comes late', async () => {
    const [before, now] = titles(2);
    server.holds = new Set([before, now]);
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
