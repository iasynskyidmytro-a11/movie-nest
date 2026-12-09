/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  MediaStatusProvider,
  useMediaStatusStore,
} from '@/contexts/media-status-context';
import { DeepDiveProvider, useDeepDive } from '@/contexts/deep-dive-context';
import type { TDeepDiveEntry } from '@/types/deep-dive';
import type { CollectionPayload } from '@/types/collection';

// Store ↔ DeepDive integration (Phase F release-prep).
//
// The pure stack-patch function `applyMovieStatusToStack` is already
// unit-tested (deep-dive-identity.test.ts). What that does NOT cover is
// the WIRING: that `DeepDiveProvider` actually subscribes to the
// app-level store on mount and routes `store.setStatus` fan-out into
// its `setStack(applyMovieStatusToStack(...))`. This test mounts the
// REAL provider stack (`MediaStatusProvider` > `DeepDiveProvider`),
// pushes entries, calls `store.setStatus(...)`, and asserts the cached
// stack entries were patched — exercising the integration seam, not a
// re-implementation of it.
//
// No mocking required: both providers are React-only over pure helpers
// (no next/navigation, no fetch). This is the "nearest full
// integration seam" the Phase F brief asked for, and it is light
// enough to mount directly.
//
// Stack setup is driven by an explicit "setup" button (clicked under
// `act`) rather than a mount effect, so every state transition is
// deterministically flushed before assertions — no effect-timing flake.

function part(tmdbId: number, title: string): CollectionPayload['parts'][number] {
  return {
    tmdbId,
    title,
    releaseDate: '2000-01-01',
    posterPath: null,
    voteAverage: null,
    libraryStatus: {
      inLibrary: false,
      inWatchList: false,
      inWishList: false,
      mediaItemId: null,
      userMediaId: null,
    },
  };
}

function Harness() {
  const dd = useDeepDive();
  const store = useMediaStatusStore();

  function setupStack() {
    // Layer 0: movie/603 (will be patched).
    dd.push({ kind: 'movie', id: 603, mediaType: 'movie' } as TDeepDiveEntry);
    // Layer 1: tv/603 — composite identity must shield it.
    dd.push({ kind: 'movie', id: 603, mediaType: 'tv' } as TDeepDiveEntry);
    // Layer 2: a collection whose parts include movie 603.
    const collection: CollectionPayload = {
      id: 9,
      name: 'Test Collection',
      overview: null,
      posterPath: null,
      backdropPath: null,
      parts: [part(603, 'The Matrix'), part(999, 'Unrelated')],
    };
    dd.push({ kind: 'collection', id: 9, resolvedData: collection } as TDeepDiveEntry);
  }

  return (
    <div>
      <button onClick={setupStack}>setup-stack</button>
      <button
        onClick={() =>
          store.setStatus({
            tmdbId: 603,
            mediaType: 'movie',
            status: { inNest: true, inWishlist: false },
          })
        }
      >
        mutate-movie-603
      </button>
      <ul>
        {dd.stack.map((e, i) => {
          if (e.kind === 'movie') {
            return (
              <li key={i}>
                {`movie-entry ${e.mediaType}/${e.id} initialStatus=${JSON.stringify(e.initialStatus ?? null)}`}
              </li>
            );
          }
          if (e.kind === 'collection' && e.resolvedData) {
            return e.resolvedData.parts.map((p) => (
              <li key={`${i}-${p.tmdbId}`}>
                {`part ${p.tmdbId} inLibrary=${p.libraryStatus.inLibrary} inWatchList=${p.libraryStatus.inWatchList}`}
              </li>
            ));
          }
          return <li key={i}>other</li>;
        })}
      </ul>
    </div>
  );
}

function renderAndSetup() {
  render(
    <MediaStatusProvider>
      <DeepDiveProvider>
        <Harness />
      </DeepDiveProvider>
    </MediaStatusProvider>,
  );
  // Push the stack deterministically under act.
  act(() => {
    fireEvent.click(screen.getByText('setup-stack'));
  });
}

function mutate() {
  act(() => {
    fireEvent.click(screen.getByText('mutate-movie-603'));
  });
}

describe('Store ↔ DeepDive integration', () => {
  it('store.setStatus patches the matching movie stack entry via the provider subscription', () => {
    renderAndSetup();

    // Pre-mutation: movie/603 entry has no initialStatus yet.
    expect(
      screen.getByText('movie-entry movie/603 initialStatus=null'),
    ).toBeInTheDocument();

    mutate();

    // The provider's subscribeAll listener ran applyMovieStatusToStack:
    // movie/603 entry initialStatus is now Nest.
    expect(
      screen.getByText(
        'movie-entry movie/603 initialStatus={"inNest":true,"inWishlist":false}',
      ),
    ).toBeInTheDocument();
  });

  it('composite identity: the tv/603 stack entry is NOT patched by a movie/603 mutation', () => {
    renderAndSetup();
    mutate();
    expect(
      screen.getByText('movie-entry tv/603 initialStatus=null'),
    ).toBeInTheDocument();
  });

  it('a collection part matching the mutated movie is patched in the cached stack entry', () => {
    renderAndSetup();

    expect(
      screen.getByText('part 603 inLibrary=false inWatchList=false'),
    ).toBeInTheDocument();

    mutate();

    // Part 603 patched to Nest wire fields; part 999 untouched.
    expect(
      screen.getByText('part 603 inLibrary=true inWatchList=true'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('part 999 inLibrary=false inWatchList=false'),
    ).toBeInTheDocument();
  });
});
