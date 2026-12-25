/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const url = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => url.params }));

import { PeopleExplorer } from '@/components/people-explorer';
import { DeepDiveProvider } from '@/contexts/deep-dive-context';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import { responseOf } from '../helpers/fetch-replies';

// Who is open at the right: the person the user chose, until they choose
// another one. The list at the left changes without them.

const NAMES: Record<number, string> = { 1: 'First Director', 2: 'Second Director', 11: 'First Actor', 12: 'Second Actor', 21: 'Found Person' };
const row = (tmdbPersonId: number) => ({ id: `p${tmdbPersonId}`, tmdbPersonId, name: NAMES[tmdbPersonId], profilePath: null, knownForDept: null });

function reply(path: string) {
  if (path.startsWith('/api/people/top')) return { results: (path.includes('role=actor') ? [11, 12] : [1, 2]).map(row) };
  if (path === '/api/people/search') return { source: 'db', results: [row(21)] };
  const tmdbPersonId = Number(path.split('/').pop());
  return {
    source: 'db',
    person: {
      tmdbPersonId, name: NAMES[tmdbPersonId], originalName: null, biography: null, knownForDepartment: null, gender: null, birthday: null,
      deathday: null, placeOfBirth: null, profilePath: null, homepage: null, popularity: null, alsoKnownAs: [], imdbId: null,
    },
    credits: { cast: [], crew: [] },
  };
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(300));
const click = async (name: RegExp | string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const type = async (text: string) => { fireEvent.change(screen.getByLabelText('Search people'), { target: { value: text } }); await settle(); };
const opened = () => screen.getByRole('heading', { level: 2 }).textContent;

async function openPage() {
  render(
    <MediaStatusProvider>
      <DeepDiveProvider>
        <PeopleExplorer />
      </DeepDiveProvider>
    </MediaStatusProvider>,
  );
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  sessionStorage.clear();
  url.params = new URLSearchParams();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => responseOf({ status: 200, body: reply(String(path)) }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('people: who is open', () => {
  it('is the first of the list while nobody was chosen', async () => {
    await openPage();
    expect(opened()).toBe('First Director');
  });

  it('stays the chosen person while the tops are switched', async () => {
    await openPage();
    await click('Top 20 Actors');
    expect(opened()).toBe('First Director');

    await click(/Second Actor/);
    await click('Top 20 Directors');
    expect(screen.queryByRole('button', { name: /First Director/ })).not.toBeNull();
    expect(opened()).toBe('Second Actor');

    await click('Top 20 Actors');
    expect(opened()).toBe('Second Actor');
  });

  it('stays the person found by a search once the box is empty again', async () => {
    await openPage();
    await type('found');
    await click(/Found Person/);
    await type('');

    expect(opened()).toBe('Found Person');
  });

  it('is the person of the link, not the first of the list', async () => {
    url.params = new URLSearchParams('personId=21');
    await openPage();
    await click('Top 20 Actors');

    expect(opened()).toBe('Found Person');
  });

  it('is the person left open before the page was closed, also after a switch', async () => {
    sessionStorage.setItem('people-explorer:state', JSON.stringify({ selectedId: 12, leaderboardRole: 'director' }));
    await openPage();
    expect(opened()).toBe('Second Actor');

    await click('Top 20 Actors');
    await click('Top 20 Directors');
    expect(opened()).toBe('Second Actor');
  });
});
