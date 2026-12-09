/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import '@testing-library/jest-dom/vitest';
import {
  MediaStatusProvider,
  useMediaStatus,
  useMediaStatusStore,
} from '@/contexts/media-status-context';
import type { TLibraryStatus } from '@/types/library-status';

// PeopleExplorer status regression (Phase F release-prep).
//
// The original PeopleExplorer bug class: a status mutation fired from
// another surface (Dashboard, DeepDive, /discover) while the
// Filmography tab was INACTIVE/unmounted was missed — when the user
// later switched to Filmography, the row still showed "Add" for a
// title that was actually now in the library.
//
// The fix (Phase C.1) replaced the bespoke `statusOverrides` listener
// with a per-card `useMediaStatus` read inside `FilmoCard`. The store
// is app-level and persists across tab switches, so a card mounting
// AFTER the event reads the latest value via `getStatus` on mount.
//
// This test exercises that exact mechanism against the REAL
// `MediaStatusProvider` + `useMediaStatus` hook, using a faithful
// reproduction of FilmoCard's status derivation:
//
//   fallback   = { inNest: inLibrary && !inWishList, inWishlist: inWishList }
//   liveStatus = useMediaStatus(mediaType, tmdbId, fallback) ?? fallback
//
// Why not render the full 761-line PeopleExplorer: doing so requires
// mocking next/navigation, next/image, useDeepDive (DeepDiveProvider),
// useToast, and the people fetch — heavy harness that tests framework
// plumbing, not the regression. The regression lives entirely in the
// per-card `useMediaStatus` seam reproduced here (the same three lines
// FilmoCard runs). See the skip note in the Phase F report.

type Credit = {
  tmdbId:      number;
  mediaType:   'movie' | 'tv';
  title:       string;
  inLibrary:   boolean;
  inWishList:  boolean;
};

// Faithful reproduction of FilmoCard's status logic + a readable label.
function FilmoCardLike({ credit }: { credit: Credit }) {
  const mediaType: 'movie' | 'tv' = credit.mediaType === 'tv' ? 'tv' : 'movie';
  const fallback: TLibraryStatus = {
    inNest:     credit.inLibrary && !credit.inWishList,
    inWishlist: credit.inWishList,
  };
  const status = useMediaStatus(mediaType, credit.tmdbId, fallback) ?? fallback;
  const label = status.inWishlist ? 'In Wishlist' : status.inNest ? 'In Nest' : 'Add';
  return <div>{`${credit.title} [${mediaType}/${credit.tmdbId}]: ${label}`}</div>;
}

// Harness: a "publisher" surface + a toggle that mounts the
// "Filmography" card on demand (simulating tab activation).
function Harness({ credits }: { credits: Credit[] }) {
  const store = useMediaStatusStore();
  const [filmographyActive, setFilmographyActive] = useState(false);

  return (
    <div>
      <button
        onClick={() =>
          // External mutation: movie/603 → Wishlist, fired while
          // Filmography is inactive (card not mounted).
          store.setStatus({
            tmdbId: 603,
            mediaType: 'movie',
            status: { inNest: false, inWishlist: true },
          })
        }
      >
        mutate-elsewhere
      </button>
      <button onClick={() => setFilmographyActive(true)}>show-filmography</button>
      {filmographyActive &&
        credits.map((c) => <FilmoCardLike key={`${c.mediaType}-${c.tmdbId}`} credit={c} />)}
    </div>
  );
}

describe('PeopleExplorer per-card status regression', () => {
  // Two credits sharing tmdbId 603 across mediaTypes — composite
  // identity must isolate the movie mutation from the tv row.
  const credits: Credit[] = [
    { tmdbId: 603, mediaType: 'movie', title: 'The Matrix', inLibrary: false, inWishList: false },
    { tmdbId: 603, mediaType: 'tv',    title: 'Some Series', inLibrary: false, inWishList: false },
  ];

  it('a card mounting AFTER an inactive-surface event shows the latest status (the regression)', () => {
    render(
      <MediaStatusProvider>
        <Harness credits={credits} />
      </MediaStatusProvider>,
    );

    // 1. Filmography inactive — fire the external mutation now.
    fireEvent.click(screen.getByText('mutate-elsewhere'));

    // 2. Switch to Filmography (card mounts AFTER the event).
    fireEvent.click(screen.getByText('show-filmography'));

    // 3. The movie row reflects the mutation — Wishlist, NOT a stale Add.
    expect(screen.getByText('The Matrix [movie/603]: In Wishlist')).toBeInTheDocument();
    expect(
      screen.queryByText('The Matrix [movie/603]: Add'),
    ).not.toBeInTheDocument();
  });

  it('composite identity: the movie mutation does NOT flip the tv row with the same tmdbId', () => {
    render(
      <MediaStatusProvider>
        <Harness credits={credits} />
      </MediaStatusProvider>,
    );

    fireEvent.click(screen.getByText('mutate-elsewhere'));
    fireEvent.click(screen.getByText('show-filmography'));

    // tv/603 was never mutated → still its fallback "Add".
    expect(screen.getByText('Some Series [tv/603]: Add')).toBeInTheDocument();
  });

  it('a card already mounted re-renders on a later event (per-key subscription)', () => {
    render(
      <MediaStatusProvider>
        <Harness credits={credits} />
      </MediaStatusProvider>,
    );

    // Mount first (active), THEN mutate.
    fireEvent.click(screen.getByText('show-filmography'));
    expect(screen.getByText('The Matrix [movie/603]: Add')).toBeInTheDocument();

    fireEvent.click(screen.getByText('mutate-elsewhere'));
    expect(screen.getByText('The Matrix [movie/603]: In Wishlist')).toBeInTheDocument();
  });
});
