/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

import { PeopleExplorer } from '@/components/people-explorer';
import { DeepDiveProvider } from '@/contexts/deep-dive-context';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import { responseOf, type Reply } from '../helpers/fetch-replies';

// The people search and the order of its answers: what is on screen belongs to
// what is in the box, whichever answer comes last.

const DEBOUNCE_MS = 300;

// The searches sent so far, each answered when the test says so.
const searches = new Map<string, (reply: Reply) => void>();

const found = (tmdbPersonId: number, name: string): Reply => ({
  status: 200,
  body: { source: 'db', results: [{ tmdbPersonId, name, profilePath: null, knownForDept: 'Acting' }] },
});

async function type(text: string) {
  fireEvent.change(screen.getByLabelText('Search people'), { target: { value: text } });
  await act(() => vi.advanceTimersByTimeAsync(DEBOUNCE_MS));
}
const answer = (query: string, reply: Reply) => act(async () => { searches.get(query)!(reply); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  searches.clear();
  sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url) !== '/api/people/search') return responseOf({ status: 200, body: { results: [] } });
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    return responseOf(await new Promise<Reply>((resolve) => { searches.set(query, resolve); }));
  });
  render(
    <MediaStatusProvider>
      <DeepDiveProvider>
        <PeopleExplorer />
      </DeepDiveProvider>
    </MediaStatusProvider>,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('people search: an answer that comes late', () => {
  it('does not replace the answer to a newer query', async () => {
    await type('an');
    await type('anna');
    await answer('anna', found(2, 'Anna Newer'));
    expect(screen.queryByText('Anna Newer')).not.toBeNull();

    await answer('an', found(1, 'Andy Older'));

    expect(screen.queryByText('Andy Older')).toBeNull();
    expect(screen.queryByText('Anna Newer')).not.toBeNull();
  });

  it('is not shown while the newer query is still on its way', async () => {
    await type('an');
    await type('anna');

    await answer('an', found(1, 'Andy Older'));

    expect(screen.queryByText('Andy Older')).toBeNull();
    expect(screen.queryByText('Searching…')).not.toBeNull();
  });

  it('does not put its failure over the newer results', async () => {
    await type('an');
    await type('anna');
    await answer('anna', found(2, 'Anna Newer'));

    await answer('an', { status: 500 });

    expect(screen.queryByText('Search failed. Try again.')).toBeNull();
    expect(screen.queryByText('Anna Newer')).not.toBeNull();
  });

  it('is dropped once the query is too short to search for', async () => {
    await type('an');
    await type('a');

    await answer('an', found(1, 'Andy Older'));

    expect(screen.queryByText('Andy Older')).toBeNull();
    expect(screen.queryByText('Searching…')).toBeNull();
  });
});

describe('people search: the current answer', () => {
  it('a failed search says so, and the next one clears it', async () => {
    await type('an');
    await answer('an', { status: 500 });
    expect(screen.queryByText('Search failed. Try again.')).not.toBeNull();
    expect(screen.queryByText('Searching…')).toBeNull();

    await type('anna');
    await answer('anna', found(2, 'Anna Newer'));

    expect(screen.queryByText('Search failed. Try again.')).toBeNull();
    expect(screen.queryByText('Anna Newer')).not.toBeNull();
  });
});
