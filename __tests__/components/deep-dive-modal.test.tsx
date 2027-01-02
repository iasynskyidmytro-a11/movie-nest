/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, type ComponentProps, type ReactNode } from 'react';
import type { RecommendationsPayload } from '@/types/recommendations';
import type { TDeepDiveContext, TDeepDiveEntry } from '@/types/deep-dive';

// What the DeepDive window does with a request that is still on its way when its
// entry is left: another one is opened over it, Back is pressed, the window is
// closed; and a top whose ranking is changed in it. Real here: the window, its
// stack and the store of the statuses. The contents are replaced by the name that
// the payload carries, a top without such a name is real.

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { named } = vi.hoisted(() => ({
  named: ({ data }: { data: unknown }) => <p>{(data as { shown: string }).shown}</p>,
}));
vi.mock('@/components/deep-dive/deep-dive-collection-content', () => ({ DeepDiveCollectionContent: named }));
vi.mock('@/components/deep-dive/deep-dive-movie-content',      () => ({ DeepDiveMovieContent: named }));
vi.mock('@/components/deep-dive/deep-dive-ranking-content', async (importOriginal) => {
  const { DeepDiveRankingContent: Real } = await importOriginal<typeof import('@/components/deep-dive/deep-dive-ranking-content')>();
  return { DeepDiveRankingContent: (props: ComponentProps<typeof Real>) => 'shown' in props.data ? named(props) : <Real {...props} /> };
});

import { DeepDiveModal } from '@/components/deep-dive/deep-dive-modal';
import { DeepDiveProvider, useDeepDive } from '@/contexts/deep-dive-context';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import { topMovieItem } from '../helpers/media-fixtures';

type Sent = { method: string; url: string; signal?: AbortSignal | null; answer: (body: object) => Promise<void> };
let sent: Sent[] = [];
// The answer is on its way already when the request is aborted.
let late = false;
let deepDive: TDeepDiveContext;
const handOut = (context: TDeepDiveContext) => { deepDive = context; };

function Harness({ children }: { children: ReactNode }) {
  const context = useDeepDive();
  useEffect(() => handOut(context), [context]);
  return <>{children}</>;
}

const payload = (shown: string): RecommendationsPayload & { shown: string } => ({
  shown, sourceTmdbId: 1, sourceMediaType: 'movie', sourceTitle: shown,
  items: [{
    tmdbId: 77, mediaType: 'movie', title: 'A Similar Film', releaseDate: null, posterPath: null, voteAverage: 8, voteCount: 9,
    libraryStatus: { mediaItemId: null, userMediaId: null, inLibrary: false, inWatchList: false, inWishList: false },
  }],
});

const open  = (entry: TDeepDiveEntry) => act(async () => { deepDive.push(entry); });
const back  = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back' })); });
const close = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })); });
const last  = () => sent.at(-1)!;
const states = () => sent.map(({ url, signal }) => `${signal?.aborted ? 'aborted' : 'running'} ${url}`);
const isShown = (name: string) => screen.queryAllByText(name, { exact: false }).length > 0;
const hasFailed = () => screen.queryByText(/failed/i) !== null;

beforeEach(() => {
  sent = [];
  late = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => new Promise((resolve, reject) => {
    const signal = init?.signal;
    if (!late) signal?.addEventListener('abort', () => reject(signal.reason as Error));
    sent.push({
      method: init?.method ?? 'GET', url: String(url), signal,
      answer: (body) => act(async () => { resolve(Response.json(body)); }),
    });
  }));
  render(<MediaStatusProvider><DeepDiveProvider><Harness><DeepDiveModal /></Harness></DeepDiveProvider></MediaStatusProvider>);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe.each<[string, [TDeepDiveEntry, string], [TDeepDiveEntry, string]]>([
  // The same number: a movie and a series are two titles.
  ['a title',         [{ kind: 'movie', id: 5, mediaType: 'movie' }, '/api/media/movie/5'],
                      [{ kind: 'movie', id: 5, mediaType: 'tv' },    '/api/media/tv/5']],
  ['a franchise',     [{ kind: 'collection', id: 5 }, '/api/collections/5'],
                      [{ kind: 'collection', id: 6 }, '/api/collections/6']],
  ['a top',           [{ kind: 'topByYear', year: '1999', sort: 'rating' }, '/api/movies/top-by-year?year=1999&sort=rating'],
                      [{ kind: 'topByDecade', decade: '1990' },             '/api/series/top-by-decade?decade=1990']],
  ['more like this',  [{ kind: 'recommendations', id: 5, mediaType: 'movie', title: 'Five' }, '/api/media/movie/5/recommendations'],
                      [{ kind: 'recommendations', id: 6, mediaType: 'movie', title: 'Six' },  '/api/media/movie/6/recommendations']],
])('the request of %s that is on its way', (_kind, [first, firstUrl], [second, secondUrl]) => {
  it('is aborted when the window closes, and sent anew when it is opened again', async () => {
    await open(first);
    expect(states()).toEqual([`running ${firstUrl}`]);

    await close();
    expect(states()).toEqual([`aborted ${firstUrl}`]);

    await open(first);
    expect(states()).toEqual([`aborted ${firstUrl}`, `running ${firstUrl}`]);
    expect(hasFailed()).toBe(false);
    await last().answer(payload('The First'));
    expect(isShown('The First')).toBe(true);
  });

  it('is aborted when another is opened over it, which gets its data; Back asks for the first one anew', async () => {
    await open(first);
    await open(second);
    expect(states()).toEqual([`aborted ${firstUrl}`, `running ${secondUrl}`]);
    await last().answer(payload('The Second'));
    expect([isShown('The Second'), hasFailed()]).toEqual([true, false]);

    await back();
    expect([isShown('The Second'), hasFailed()]).toEqual([false, false]);
    expect(states().slice(2)).toEqual([`running ${firstUrl}`]);
    await last().answer(payload('The First'));
    expect(isShown('The First')).toBe(true);
  });

  it('changes nothing in the one opened after it when its answer comes after all', async () => {
    late = true;
    await open(first);
    await open(second);

    await sent[0].answer(payload('The First'));
    expect([isShown('The First'), hasFailed()]).toEqual([false, false]);

    await last().answer(payload('The Second'));
    expect([isShown('The First'), isShown('The Second')]).toEqual([false, true]);
  });
});

it('a title that the user adds in the window is added although the window is closed at once', async () => {
  await open({ kind: 'recommendations', id: 5, mediaType: 'movie', title: 'Five' });
  await last().answer(payload('Five'));

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /to Nest/i })); });
  await close();

  expect(sent.slice(1).map(({ method, url, signal }) => [method, url, signal])).toEqual([['POST', '/api/movies', undefined]]);
});

it('another ranking chosen in the top of a year is loaded in its place, stays after Back and is no step of it', async () => {
  Element.prototype.scrollIntoView = () => {};   // jsdom has none
  const ranking = () => screen.getByRole('combobox', { name: 'Ranking' });
  const topOf = (title: string) => ({ year: '1999', items: [topMovieItem({ title })] });
  await open({ kind: 'topByYear', year: '1999', sort: 'rating' });
  await last().answer(topOf('The Best Rated'));
  expect([ranking().textContent, isShown('The Best Rated')]).toEqual(['Top Rated', true]);

  fireEvent.keyDown(ranking(), { key: 'ArrowDown' });
  await act(async () => { fireEvent.keyDown(screen.getByRole('option', { name: /^Top Profit/ }), { key: 'Enter' }); });
  expect(last().url).toBe('/api/movies/top-by-year?year=1999&sort=profit');
  expect(isShown('The Best Rated')).toBe(false);
  await last().answer(topOf('The Best Earner'));
  expect([ranking().textContent, isShown('The Best Earner')]).toEqual(['Top Profit', true]);

  await open({ kind: 'movie', id: 5, mediaType: 'movie' });
  await back();
  expect([ranking().textContent, isShown('The Best Earner')]).toEqual(['Top Profit', true]);
  expect(sent).toHaveLength(3);   // the two rankings and the title: Back asks for nothing
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
});
