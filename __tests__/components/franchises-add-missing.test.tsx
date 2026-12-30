/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const bulkAdd = vi.hoisted(() => ({ open: true }));
vi.mock('@/lib/franchise-bulk-add', () => ({ get FRANCHISE_BULK_ADD_OPEN() { return bulkAdd.open; } }));

import { FranchisesDetailPane } from '@/components/franchises/franchises-detail-pane';
import { DeepDiveProvider } from '@/contexts/deep-dive-context';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import { responseOf } from '../helpers/fetch-replies';

// "Add N missing to ...": the window lists the films, and only the ones left
// ticked go to the library. The app has it closed (lib/franchise-bulk-add.ts);
// these tests open it, so the code that is kept still works when it is opened.

const part = (tmdbId: number, title: string, list: 'nest' | null = null) => ({
  tmdbId, title, releaseDate: `200${tmdbId}-06-01`, posterPath: null, voteAverage: 7,
  libraryStatus: { mediaItemId: null, userMediaId: null, inLibrary: list === 'nest', inWatchList: false, inWishList: false },
});
const FRANCHISE = {
  id: 10, name: 'Example Collection', overview: null, posterPath: null, backdropPath: null,
  parts: [part(1, 'Owned Film', 'nest'), part(2, 'Second Film'), part(3, 'Third Film'), part(4, 'Fourth Film')],
};
const ROW = { collectionId: 10, name: 'Example Collection', posterPath: null, weightedRating: 7, totalParts: 4, ownedNestCount: 1, ownedPercent: 0.25, newestReleaseDate: null };

let added: Array<{ id: string; inWishList: boolean }> = [];

const openWindow = (list: 'Nest' | 'Planned') => fireEvent.click(screen.getByRole('button', { name: `Add 3 missing to ${list}` }));
const dialog = () => within(screen.getByRole('alertdialog'));
const tick = (title: RegExp) => dialog().getByRole<HTMLInputElement>('checkbox', { name: title });
const confirm = (list: 'Nest' | 'Planned') => dialog().getByRole<HTMLButtonElement>('button', { name: `Add to ${list}` });

const openPane = () => render(
  <MediaStatusProvider>
    <DeepDiveProvider>
      <FranchisesDetailPane row={ROW} />
    </DeepDiveProvider>
  </MediaStatusProvider>,
);

beforeEach(() => {
  added = [];
  bulkAdd.open = true;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method !== 'POST') return responseOf({ status: 200, body: FRANCHISE });
    added.push(JSON.parse(String(init.body)) as (typeof added)[number]);
    return responseOf({ status: 200, body: {} });
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('Add N missing to ...', () => {
  beforeEach(async () => {
    openPane();
    await screen.findByRole('button', { name: 'Add 3 missing to Nest' });
  });

  it('lists the missing films, all of them ticked', () => {
    openWindow('Nest');

    expect(dialog().getAllByRole('checkbox')).toHaveLength(3);
    expect([/Second/, /Third/, /Fourth/].map((title) => tick(title).checked)).toEqual([true, true, true]);
    expect(dialog().getByRole('heading').textContent).toBe('Add 3 films to Nest?');
  });

  it('adds the films left ticked and no other', async () => {
    openWindow('Planned');
    fireEvent.click(tick(/Third/));
    expect(dialog().getByRole('heading').textContent).toBe('Add 2 films to Planned?');
    fireEvent.click(confirm('Planned'));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add 1 missing to Nest' })).not.toBeNull());
    expect(added.map(({ id, inWishList }) => [id, inWishList])).toEqual([['tmdb-movie-2', true], ['tmdb-movie-4', true]]);
  });

  it('has nothing to confirm while no film is ticked', () => {
    openWindow('Nest');
    for (const title of [/Second/, /Third/, /Fourth/]) fireEvent.click(tick(title));

    expect(confirm('Nest').disabled).toBe(true);
  });

  it('forgets what was unticked once it is closed', async () => {
    openWindow('Nest');
    fireEvent.click(tick(/Third/));
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Cancel' })); });
    openWindow('Nest');

    expect(tick(/Third/).checked).toBe(true);
    expect(added).toEqual([]);
  });
});

describe('Add N missing to ... as the app has it', () => {
  it('is not offered, and a missing film is still added by its own buttons', async () => {
    const { FRANCHISE_BULK_ADD_OPEN } = await vi.importActual<typeof import('@/lib/franchise-bulk-add')>('@/lib/franchise-bulk-add');
    bulkAdd.open = FRANCHISE_BULK_ADD_OPEN;
    openPane();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Nest' }))[0]);

    expect(screen.queryByRole('button', { name: /missing to/ })).toBeNull();
    await waitFor(() => expect(added.map(({ id, inWishList }) => [id, inWishList])).toEqual([['tmdb-movie-2', false]]));
  });
});
