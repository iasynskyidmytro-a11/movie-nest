/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  MediaStatusProvider,
  useMediaStatusStore,
} from '@/contexts/media-status-context';
import { DeepDiveProvider, useDeepDive } from '@/contexts/deep-dive-context';
import type { TDeepDiveEntry } from '@/types/deep-dive';

// Store ↔ DeepDive integration.
//
// `applyMovieStatusToStack` has its own unit tests
// (deep-dive-identity.test.ts). What they do NOT cover is the WIRING: that
// `DeepDiveProvider` subscribes to the app-level store on mount and routes
// the `store.setStatus` fan-out into `applyMovieStatusToStack`. So the REAL
// providers are mounted. Nothing is mocked: both are React-only over pure
// helpers (no next/navigation, no fetch).
//
// Stack setup is driven by an explicit "setup" button (a click, which the
// testing library runs under `act`) rather than a mount effect, so every
// state transition is deterministically flushed before assertions — no
// effect-timing flake.

function Harness() {
  const dd = useDeepDive();
  const store = useMediaStatusStore();

  // Which entries a change reaches and which it must leave alone (the same TMDb
  // number of the other media type, the parts of a collection) is decided by
  // `applyMovieStatusToStack`: `__tests__/unit/deep-dive-identity.test.ts`.
  function setupStack() {
    dd.push({ kind: 'movie', id: 603, mediaType: 'movie' } as TDeepDiveEntry);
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
  fireEvent.click(screen.getByText('setup-stack'));
}

const mutate = () => fireEvent.click(screen.getByText('mutate-movie-603'));

describe('Store ↔ DeepDive integration', () => {
  it('store.setStatus patches the matching movie stack entry via the provider subscription', () => {
    renderAndSetup();

    expect(screen.getByText('movie-entry movie/603 initialStatus=null')).toBeTruthy();

    mutate();

    // The provider's subscribeAll listener ran applyMovieStatusToStack:
    // movie/603 entry initialStatus is now Nest.
    expect(screen.getByText('movie-entry movie/603 initialStatus={"inNest":true,"inWishlist":false}')).toBeTruthy();
  });
});
