/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { useEffect } from 'react';
import { FilmoCard } from '@/components/people/filmo-card';
import { MediaStatusProvider, useMediaStatusStore } from '@/contexts/media-status-context';
import type { FilmoItem } from '@/components/people/people-types';
import type { TLibraryStatus } from '@/types/library-status';

// The library status a filmography card of /people shows.
//
// The bug this stands for: a title was added or moved on another surface
// (Dashboard, a DeepDive window, /discover) while the Filmography tab was not
// on screen, and its card still offered to add it when the tab was opened.
// Since then every card reads the app-wide status store itself: the value
// that is there when the card mounts, and each later change for its own title.
//
// FilmoCard, the MovieCard inside it, the status hook and the store are the
// real ones. Nothing is replaced: the credits have no poster, so no image is
// loaded, and no button is pressed, so nothing is sent and nothing animates.

function credit(mediaType: 'movie' | 'tv', tmdbId: number, title: string, inLibrary = false): FilmoItem {
  return {
    key: `${mediaType}-${tmdbId}`,
    tmdbId,
    mediaType,
    title,
    posterPath: null,
    releaseDate: null,
    voteAverage: null,
    voteCount: null,
    episodeCount: null,
    numberOfEpisodes: null,
    roles: [],
    libraryStatus: { mediaItemId: null, userMediaId: null, inLibrary, inWatchList: false, inWishList: false },
  };
}

// The filmography as the server gave it. Two credits share the TMDb id 603:
// a movie and a series with one id are different titles.
const CREDITS = [
  credit('movie', 603, 'The Matrix'),
  credit('tv',    603, 'Some Series', true),
  credit('movie', 604, 'Another Movie'),
];

// Another surface of the app: it publishes a change of status to the store.
const elsewhere = { store: null as ReturnType<typeof useMediaStatusStore> | null };
function Elsewhere() {
  const store = useMediaStatusStore();
  useEffect(() => { elsewhere.store = store; }, [store]);
  return null;
}
const publish = (mediaType: 'movie' | 'tv', tmdbId: number, status: TLibraryStatus) =>
  act(() => elsewhere.store!.setStatus({ tmdbId, mediaType, status }));

// The People page with the Filmography tab open or closed. The store belongs
// to the app, not to the tab: it is there before the cards are.
const page = (filmographyOpen: boolean) => (
  <MediaStatusProvider>
    <Elsewhere />
    {filmographyOpen && (
      <ul>
        {CREDITS.map((item) => <FilmoCard key={item.key} item={item} onPreview={() => {}} />)}
      </ul>
    )}
  </MediaStatusProvider>
);

// What a card says of its title's place in the library: the badge, if it has
// one, and its buttons.
function shown(title: string) {
  const card = within(screen.getAllByText(title)[0].closest('li')!);
  return {
    badge:   card.queryAllByTitle(/^In your /)[0]?.textContent ?? null,
    buttons: card.getAllByRole('button').map((button) => button.textContent),
  };
}
const NOT_ADDED = { badge: null,      buttons: ['Nest', 'Planned', 'Details'] };
const PLANNED   = { badge: 'Planned', buttons: ['Nest', 'Details'] };
const IN_NEST   = { badge: 'In Nest', buttons: ['Details'] };

const TO_PLANNED: TLibraryStatus = { inNest: false, inWishlist: true };
const TO_NEST:    TLibraryStatus = { inNest: true,  inWishlist: false };
const REMOVED:    TLibraryStatus = { inNest: false, inWishlist: false };

describe('the library status on a filmography card', () => {
  it('shows a change that was made elsewhere while the tab was closed', () => {
    const { rerender } = render(page(false));
    publish('movie', 603, TO_PLANNED);

    rerender(page(true));
    expect(shown('The Matrix')).toEqual(PLANNED);
  });

  it('shows what the server said, then each change made elsewhere while the tab is open', () => {
    render(page(true));
    expect(shown('The Matrix')).toEqual(NOT_ADDED);

    publish('movie', 603, TO_PLANNED);
    expect(shown('The Matrix')).toEqual(PLANNED);
    publish('movie', 603, TO_NEST);
    expect(shown('The Matrix')).toEqual(IN_NEST);
    publish('movie', 603, REMOVED);
    expect(shown('The Matrix')).toEqual(NOT_ADDED);
  });

  it('takes a change for its own title only: not for another one, not for the series with the same TMDb id', () => {
    const { rerender } = render(page(false));
    publish('movie', 603, TO_PLANNED);

    // A change from before the cards were there.
    rerender(page(true));
    expect([shown('Some Series'), shown('Another Movie')]).toEqual([IN_NEST, NOT_ADDED]);

    // A change that finds them on screen.
    publish('tv', 603, REMOVED);
    expect([shown('The Matrix'), shown('Some Series'), shown('Another Movie')]).toEqual([PLANNED, NOT_ADDED, NOT_ADDED]);
  });
});
