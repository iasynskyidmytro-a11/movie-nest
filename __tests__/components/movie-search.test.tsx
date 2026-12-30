/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

// Leaving the page is replaced by a recorder; what it does is covered in
// `__tests__/unit/log-out.test.ts`.
vi.mock('@/lib/log-out', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/log-out')>()),
  leaveThroughSessionExpired: vi.fn(),
}));

import { MovieSearch } from '@/components/movie-search';
import { Toaster } from '@/components/ui/toaster';
import { DeepDiveProvider } from '@/contexts/deep-dive-context';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import { leaveThroughSessionExpired } from '@/lib/log-out';
import { responseOf, type Reply } from '../helpers/fetch-replies';

// The title search of /discover: what is said when it fails, and what an answer
// may still do after the box was emptied.

// The searches sent so far, each answered when the test says so.
const searches = new Map<string, (reply: Reply) => void>();

const found = (tmdbId: number, title: string, more: { incomplete?: true } = {}): Reply => ({
  status: 200,
  body: {
    source: 'db',
    ...more,
    results: [{ id: `tmdb-movie-${tmdbId}`, tmdbId, mediaType: 'movie', title, overview: null, releaseDate: '2001-06-01', posterPath: null, tmdbRating: 7, actors: '' }],
  },
});
const NOTHING_FOUND: Reply = { status: 200, body: { source: 'tmdb', results: [] } };
const REFUSED: Reply = { status: 401, body: { error: 'Not authenticated' } };
const FAILED: Reply = { status: 500, body: { error: 'Failed to search movies' } };

const box = () => screen.getByPlaceholderText<HTMLInputElement>('Add movie to nest via title...');
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Search/ });
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const answer = (title: string, reply: Reply) => act(async () => { searches.get(title)!(reply); });
function search(title: string) {
  type(title);
  fireEvent.click(button());
  expect(searches.has(title)).toBe(true);
}

const resultsAreOpen = () => screen.queryByText('Search results') !== null;
const shows = (text: string) => screen.queryAllByText(text).length > 0;
const messages = () => document.querySelectorAll('[data-toast]').length;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  searches.clear();
  localStorage.clear();
  vi.mocked(leaveThroughSessionExpired).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/trending') return responseOf({ status: 200, body: { fetchedAt: Date.now(), items: [] } });
    if (url.pathname !== '/api/search') return responseOf({ status: 200, body: [] });
    return responseOf(await new Promise<Reply>((resolve) => { searches.set(url.searchParams.get('query')!, resolve); }));
  });
  await act(async () => {
    render(
      <MediaStatusProvider>
        <DeepDiveProvider>
          <Toaster />
          <MovieSearch />
        </DeepDiveProvider>
      </MediaStatusProvider>,
    );
  });
});
afterEach(() => {
  // The messages outlive the page: let their time run out.
  act(() => { vi.runAllTimers(); });
  expect(messages()).toBe(0);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('title search: a failure is not an empty result', () => {
  it('a failed search says so in the words of the server', async () => {
    search('heat');
    await answer('heat', FAILED);

    expect(shows('Search failed')).toBe(true);
    expect(shows('Failed to search movies')).toBe(true);
    expect(shows('No results found')).toBe(false);
    expect(button().disabled).toBe(false);
  });

  it.each<[string, Reply]>([
    ['the page of a proxy', new Response('<html>502 Bad Gateway</html>', { status: 502 })],
    ['no answer at all', 'network-error'],
    ['an answer that cannot be read', new Response('<html></html>', { status: 200 })],
  ])('%s: a neutral sentence, without the technical reason', async (_name, reply) => {
    search('heat');
    await answer('heat', reply);

    expect(shows('Search failed')).toBe(true);
    expect(shows('Please try again.')).toBe(true);
    expect(button().disabled).toBe(false);
  });

  it('the session is not accepted: says so and offers the way to the sign-in', async () => {
    search('heat');
    await answer('heat', REFUSED);

    expect(shows("We couldn't verify your session. Sign in again to continue.")).toBe(true);
    expect(shows('No results found')).toBe(false);
    expect(leaveThroughSessionExpired).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(leaveThroughSessionExpired).toHaveBeenCalledTimes(1);
  });

  it('titles of our catalogue alone, because TMDb failed: shown with a note, which goes with the next whole answer', async () => {
    const note = 'TMDb is unavailable right now, so some titles may be missing.';
    search('heat');
    await answer('heat', found(1, 'Heat', { incomplete: true }));

    expect(shows('Heat')).toBe(true);
    expect(shows(note)).toBe(true);

    search('ran');
    await answer('ran', found(2, 'Ran'));

    expect(shows('Ran')).toBe(true);
    expect(shows(note)).toBe(false);
  });

  it('a search that found nothing still says that', async () => {
    search('heat');
    await answer('heat', NOTHING_FOUND);

    expect(shows('No results found')).toBe(true);
    expect(shows('Search failed')).toBe(false);
  });
});

describe('title search: the box is emptied while the search is on its way', () => {
  it.each<[string, Reply]>([
    ['results', found(1, 'Older Film')],
    ['an empty list', NOTHING_FOUND],
    ['a failure', FAILED],
    ['a refused session', REFUSED],
    ['no answer', 'network-error'],
  ])('%s: nothing opens and nothing is said', async (_name, reply) => {
    search('older');
    type('');
    expect(button().textContent).toBe('Search');

    await answer('older', reply);

    expect(resultsAreOpen()).toBe(false);
    expect(messages()).toBe(0);
    expect(button().textContent).toBe('Search');
  });

  it.each<[string, Reply]>([
    ['results', found(1, 'Older Film')],
    ['a failure', FAILED],
  ])('another search starts at once, and %s of the older one do not touch it', async (_name, reply) => {
    search('older');
    fireEvent.click(screen.getByRole('button', { name: '✕' }));
    search('newer');

    await answer('older', reply);
    expect(resultsAreOpen()).toBe(false);
    expect(messages()).toBe(0);
    expect(button().textContent).toBe('Searching...');

    await answer('newer', found(2, 'Newer Film'));
    expect(resultsAreOpen()).toBe(true);
    expect(shows('Newer Film')).toBe(true);
    expect(shows('Older Film')).toBe(false);
    expect(button().textContent).toBe('Search');
  });

  it('an answer that comes after the newer one does not replace its results', async () => {
    search('older');
    type('');
    search('newer');
    await answer('newer', found(2, 'Newer Film'));

    await answer('older', found(1, 'Older Film'));

    expect(shows('Newer Film')).toBe(true);
    expect(shows('Older Film')).toBe(false);
  });
});
