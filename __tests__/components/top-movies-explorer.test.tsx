/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const ALL_TIME = 'mediaType=movie&mode=all-time&sort=rating&size=10';
const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replaced: [] as string[] }));
vi.mock('next/navigation', () => ({
  useRouter:       () => ({ replace: (url: string) => { nav.replaced.push(url); } }),
  useSearchParams: () => nav.params,
}));
// Leaving the page is replaced by a recorder; what it does is covered in
// `__tests__/unit/log-out.test.ts`.
vi.mock('@/lib/log-out', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/log-out')>()),
  leaveThroughSessionExpired: vi.fn(),
}));

import { TopMoviesExplorer } from '@/components/top-movies/top-movies-explorer';
import { DeepDiveProvider } from '@/contexts/deep-dive-context';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import { leaveThroughSessionExpired } from '@/lib/log-out';
import { requestsOf, serverAnswers, type Reply } from '../helpers/fetch-replies';
import { topMovieItem } from '../helpers/media-fixtures';

// Which top an address opens, and what /top-movies says when a list could not be
// loaded, with the way out it offers.

const button = (name: string) => screen.queryByRole('button', { name });
const ranking = () => screen.getByRole('combobox', { name: 'Ranking' });
/** Opens the list of the kinds of a top; each is named with what it goes by. */
const rankings = () => {
  fireEvent.keyDown(ranking(), { key: 'ArrowDown' });
  return screen.getAllByRole('option');
};
const yearShown = () => (screen.getByRole('textbox', { name: 'Year' }) as HTMLInputElement).value;

function openPage(...replies: Reply[]) {
  const server = serverAnswers(...replies);
  render(
    <MediaStatusProvider>
      <DeepDiveProvider>
        <TopMoviesExplorer />
      </DeepDiveProvider>
    </MediaStatusProvider>,
  );
  return server;
}
const refused = () => screen.findByText('Failed to load all-time top movies.');

beforeEach(() => {
  sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {};   // jsdom has none
  nav.params = new URLSearchParams(ALL_TIME);
  nav.replaced = [];
  vi.mocked(leaveThroughSessionExpired).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a top that could not be loaded', () => {
  it('the session is not accepted: says so and offers the way to the sign-in instead of Retry', async () => {
    openPage({ status: 401, body: { error: 'Not authenticated' } });
    await refused();

    expect(screen.queryByText("We couldn't verify your session. Sign in again to continue.")).not.toBeNull();
    expect(screen.queryByText(/UNAUTHENTICATED/)).toBeNull();
    expect(button('Retry')).toBeNull();
    expect(leaveThroughSessionExpired).not.toHaveBeenCalled();

    fireEvent.click(button('Sign in')!);
    expect(leaveThroughSessionExpired).toHaveBeenCalledTimes(1);
  });

  it('any other refusal keeps the words of the server, and Retry loads the list', async () => {
    openPage(
      { status: 500, body: { error: 'Internal error' } },
      { status: 200, body: { sort: 'rating', items: [topMovieItem({ title: 'First Film' })] } },
    );
    await refused();
    expect(screen.queryByText('Internal error')).not.toBeNull();
    expect(button('Sign in')).toBeNull();

    fireEvent.click(button('Retry')!);

    expect(await screen.findByText('First Film')).toBeTruthy();
    expect(button('Retry')).toBeNull();
  });

  it.each<[string, Reply]>([
    ['the page of a proxy', new Response('<html>502 Bad Gateway</html>', { status: 502 })],
    ['no answer at all', 'network-error'],
    ['an answer that cannot be read', new Response('<html></html>', { status: 200 })],
  ])('%s: a neutral sentence, without the technical reason', async (_name, reply) => {
    openPage(reply);
    await refused();

    expect(screen.queryByText('Please try again.')).not.toBeNull();
    expect(button('Retry')).not.toBeNull();
  });

  it('the latest year could not be found: the page stays, with a way to every other year and to the other tops', async () => {
    nav.params = new URLSearchParams('mode=year&sort=rating');
    const server = openPage(
      { status: 500, body: { error: 'Internal error' } },
      { status: 200, body: { year: '2025', sort: 'rating', items: [topMovieItem({ title: 'First Film' })] } },
    );
    await screen.findByText('Failed to load top movies.');

    const thisYear = new Date().getFullYear();
    fireEvent.click(button('Previous year')!);
    fireEvent.click(button('All-Time')!);
    expect(nav.replaced).toEqual([
      `/top-movies?mode=year&sort=rating&year=${thisYear - 1}`,
      '/top-movies?mode=all-time&sort=rating',
    ]);

    fireEvent.click(button('Retry')!);
    await screen.findAllByText('First Film');
    await waitFor(() => expect(yearShown()).toBe('2025'));
    expect(requestsOf(server).map(({ url }) => url)).toEqual(Array(2).fill('/api/movies/top-by-year?sort=rating&limit=10'));
  });
});

describe('the top that an address opens', () => {
  const thisYear = new Date().getFullYear();
  const list = { status: 200, body: { sort: 'rating', items: [topMovieItem({ title: 'First Film' })] } };
  const open = async (address: string) => {
    nav.params = new URLSearchParams(address);
    const server = openPage(list);
    await screen.findAllByText('First Film');
    return requestsOf(server)[0].url;
  };

  it.each([
    ['mode=year&year=1994&sort=rating&size=30',    '/api/movies/top-by-year?year=1994&sort=rating&limit=30',       'Top 30'],
    ['mode=year&year=1994&sort=rating&size=100',   '/api/movies/top-by-year?year=1994&sort=rating&limit=30',       'Top 30'],
    ['mode=year&year=1994&sort=revenue&size=100',  '/api/movies/top-by-year?year=1994&sort=revenue&limit=30',      'Top 30'],
    ['mode=all-time&sort=profit&size=100',         '/api/movies/top-all-time?sort=profit&limit=100',               'Top 100'],
    ['mode=all-time&sort=rating&size=30',          '/api/movies/top-all-time?sort=rating&limit=100',               'Top 100'],
    ['mediaType=tv&mode=decade&decade=1990&size=100', '/api/series/top-by-decade?decade=1990&sort=rating&limit=30', 'Top 30'],
    ['mediaType=tv&mode=all-time&sort=votes&size=100', '/api/series/top-all-time?sort=votes&limit=100',            'Top 100'],
    ['mediaType=tv&mode=all-time&sort=roi&size=100',   '/api/series/top-all-time?sort=rating&limit=100',           'Top 100'],
  ])('%s: the whole of that top', async (address, request, whole) => {
    expect(await open(address)).toBe(request);
    expect(button(whole)).not.toBeNull();
  });

  it.each([
    ['mode=year&year=1935&sort=rating',          'year=1950&sort=rating'],
    ['mode=year&year=1935&sort=revenue',         'year=1935&sort=revenue'],
    ['mode=year&year=1935&sort=profit',          'year=1950&sort=profit'],
    [`mode=year&year=${thisYear}&sort=rating`,   `year=${thisYear}&sort=rating`],
    ['mediaType=tv&mode=decade&decade=1950',     'decade=2020'],
  ])('%s: a period that has a top', async (address, period) => {
    expect(await open(address)).toContain(`?${period}&`);
  });

  it('no year is chosen, or one that is none: the server finds it, and the picker goes on from there', async () => {
    nav.params = new URLSearchParams('mode=year&year=last&sort=rating');
    const server = openPage({ status: 200, body: { year: '2025', sort: 'rating', items: [topMovieItem({ title: 'First Film' })] } });
    expect(yearShown()).toBe('');
    expect(button('Previous year')).toHaveProperty('disabled', true);

    await screen.findAllByText('First Film');
    expect(requestsOf(server).map(({ url }) => url)).toEqual(['/api/movies/top-by-year?sort=rating&limit=10']);
    await waitFor(() => expect(yearShown()).toBe('2025'));

    fireEvent.click(button('Top 30')!);
    fireEvent.click(button('Previous year')!);
    // The first address still names no year: the other length is of the latest top as well.
    expect(nav.replaced).toEqual(['/top-movies?mode=year&sort=rating&size=30', '/top-movies?mode=year&year=2024&sort=rating']);
  });

  it('leaving the field of the year as it was chooses nothing, another year typed there is chosen', async () => {
    nav.params = new URLSearchParams('mode=year&sort=rating');
    openPage({ status: 200, body: { year: '2025', sort: 'rating', items: [topMovieItem({ title: 'First Film' })] } });
    await waitFor(() => expect(yearShown()).toBe('2025'));
    const field = screen.getByRole('textbox', { name: 'Year' });

    fireEvent.blur(field);
    expect(nav.replaced).toEqual([]);

    fireEvent.change(field, { target: { value: '1994' } });
    fireEvent.blur(field);
    expect(nav.replaced).toEqual(['/top-movies?mode=year&sort=rating&year=1994']);
  });

  it('another top brings its own first year and its own length into the address', async () => {
    await open('mediaType=movie&mode=year&year=1935&sort=revenue&size=100');

    fireEvent.keyDown(rankings()[0], { key: 'Enter' });

    expect(nav.replaced).toEqual(['/top-movies?mediaType=movie&mode=year&year=1950&sort=rating&size=30']);
  });

  it('movies have every kind of a top, series the two that TMDb has the numbers for', async () => {
    await open('mode=all-time&sort=profit');
    expect(ranking().textContent).toBe('Top Profit');
    expect(rankings().map((option) => option.textContent)).toEqual([
      'Top RatedTMDB rating', 'Most VotedNumber of votes',
      'Top GrossingWorldwide revenue', 'Top ProfitRevenue minus budget', 'Top ROIProfit as % of budget',
    ]);
    cleanup();

    await open('mediaType=tv&mode=all-time&sort=votes');
    expect(ranking().textContent).toBe('Most Voted');
    expect(rankings()).toHaveLength(2);
    expect(screen.queryByText('Box office')).toBeNull();
  });

  it.each([['profit', 'rating'], ['votes', 'votes']])('from the movies by %s to the series by %s', async (sort, seriesSort) => {
    await open(`mediaType=movie&mode=year&year=1994&sort=${sort}`);

    fireEvent.click(button('Series')!);

    expect(nav.replaced).toEqual([`/top-movies?mediaType=tv&mode=decade&year=1994&sort=${seriesSort}`]);
  });

  it.each([
    ['votes',   '38.1K votes', {}],
    ['votes',   '855 votes',   { voteCount: 855 }],
    ['revenue', '$2.9B',       {}],
    ['profit',  '+$2.7B',      {}],
    ['profit',  '+$763.0M',    { revenue: 1_000_000_000 }],
    ['roi',     '+1.1K%',      {}],
  ])('a row shows what the top by %s goes by: %s', async (sort, shown, changes) => {
    nav.params = new URLSearchParams(`mode=all-time&sort=${sort}&size=100`);
    openPage({ status: 200, body: { sort, items: [topMovieItem({
      title: 'First Film', voteAverage: 7.6, voteCount: 38_112, budget: 237_000_000, revenue: 2_923_706_026, ...changes,
    })] } });

    expect(await screen.findByText(shown)).toBeTruthy();
  });

  it('a year that nobody chose is not remembered, one that was chosen is', async () => {
    const remembered = () => JSON.parse(sessionStorage.getItem('topMovies:state')!) as { year?: number };

    await open('mode=year&sort=rating');
    expect(remembered()).not.toHaveProperty('year');
    cleanup();

    await open('mode=year&sort=rating&year=1994');
    expect(remembered().year).toBe(1994);
  });

  it('what was remembered is put right before it is opened', async () => {
    sessionStorage.setItem('topMovies:state', JSON.stringify({ mediaType: 'movie', mode: 'year', year: 1935, decade: 1950, sort: 'rating', size: 100 }));

    await open('');

    expect(nav.replaced).toEqual(['/top-movies?mediaType=movie&mode=year&year=1950&decade=2020&sort=rating&size=30']);
  });
});
