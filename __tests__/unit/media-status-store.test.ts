import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMediaStatusStore } from '@/lib/media-status-store';
import { buildLibraryId } from '@/lib/library-id';
import type { MediaStatusEvent, MediaStatusStore } from '@/types/media-status';
import type { TLibraryStatus } from '@/types/library-status';

// Pure-function tests for `createMediaStatusStore`. The store has no
// React dependency, so these tests run against the raw factory.
//
// Architectural contract: see
// `docs/architecture/media-status-architecture.md` §4, §8.

describe('createMediaStatusStore — setStatus + getStatus basics', () => {
  let store: MediaStatusStore;
  beforeEach(() => {
    store = createMediaStatusStore();
  });

  it('getStatus returns null for an unknown key', () => {
    expect(store.getStatus('movie', 603)).toBeNull();
  });

  it('setStatus writes a value that getStatus reads back', () => {
    const status: TLibraryStatus = { inNest: true, inWishlist: false };
    store.setStatus({ tmdbId: 603, mediaType: 'movie', status });
    expect(store.getStatus('movie', 603)).toEqual(status);
  });

  it('setStatus stores a FRESH object reference (per-key Model A identity)', () => {
    const input: TLibraryStatus = { inNest: true, inWishlist: false };
    store.setStatus({ tmdbId: 603, mediaType: 'movie', status: input });
    const stored = store.getStatus('movie', 603);
    // Caller-provided object must not be retained — the store wraps
    // it so the contract is "value identity per write" rather than
    // "caller's reference reused".
    expect(stored).not.toBe(input);
    expect(stored).toEqual(input);
  });

  it('repeated getStatus calls return the SAME reference until next setStatus', () => {
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    const a = store.getStatus('movie', 603);
    const b = store.getStatus('movie', 603);
    expect(a).toBe(b);
  });

  it('a subsequent non-no-op setStatus changes the stored reference', () => {
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    const a = store.getStatus('movie', 603);
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: false, inWishlist: true },
    });
    const b = store.getStatus('movie', 603);
    expect(a).not.toBe(b);
  });
});

describe('createMediaStatusStore — no-op suppression and version counter', () => {
  let store: MediaStatusStore;
  beforeEach(() => {
    store = createMediaStatusStore();
  });

  it('initial version is 0', () => {
    expect(store.getVersion()).toBe(0);
  });

  it('first setStatus bumps version to 1', () => {
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    expect(store.getVersion()).toBe(1);
  });

  it('setStatus with the SAME value is a no-op (version does not bump, listeners do not fire)', () => {
    const status: TLibraryStatus = { inNest: true, inWishlist: false };
    const listener = vi.fn();
    store.subscribeAll(listener);

    store.setStatus({ tmdbId: 603, mediaType: 'movie', status });
    expect(store.getVersion()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    // Second write with identical value — must be silently suppressed.
    store.setStatus({ tmdbId: 603, mediaType: 'movie', status });
    expect(store.getVersion()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('setStatus with a different value bumps version and fires', () => {
    const listener = vi.fn();
    store.subscribeAll(listener);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: false, inWishlist: true },
    });
    expect(store.getVersion()).toBe(2);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('createMediaStatusStore — version is observed AFTER write inside listeners', () => {
  it('listener invoked during setStatus observes the post-write version', () => {
    const store = createMediaStatusStore();
    let observedVersion: number | null = null;
    store.subscribeAll(() => {
      observedVersion = store.getVersion();
    });
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    expect(observedVersion).toBe(1);
  });

  it('listener invoked during setStatus observes the post-write status value', () => {
    const store = createMediaStatusStore();
    let observed: TLibraryStatus | null = null;
    store.subscribeAll(() => {
      observed = store.getStatus('movie', 603);
    });
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    expect(observed).toEqual({ inNest: true, inWishlist: false });
  });
});

describe('createMediaStatusStore — subscribeAll fan-out', () => {
  it('fires every registered subscribeAll listener', () => {
    const store = createMediaStatusStore();
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    store.subscribeAll(a);
    store.subscribeAll(b);
    store.subscribeAll(c);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(c).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe stops the listener firing', () => {
    const store = createMediaStatusStore();
    const a = vi.fn();
    const unsub = store.subscribeAll(a);
    unsub();
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    expect(a).not.toHaveBeenCalled();
  });
});

describe('createMediaStatusStore — subscribeToKey composite identity', () => {
  it('fires for the matching key only', () => {
    const store = createMediaStatusStore();
    const movieListener = vi.fn();
    const tvListener   = vi.fn();
    store.subscribeToKey(buildLibraryId(123, 'movie'), movieListener);
    store.subscribeToKey(buildLibraryId(123, 'tv'),    tvListener);

    store.setStatus({
      tmdbId: 123,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(movieListener).toHaveBeenCalledTimes(1);
    expect(tvListener).not.toHaveBeenCalled();
  });

  it('movie/123 and tv/123 are fully isolated (composite identity invariant)', () => {
    const store = createMediaStatusStore();

    store.setStatus({
      tmdbId: 123,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    expect(store.getStatus('movie', 123)).toEqual({ inNest: true, inWishlist: false });
    expect(store.getStatus('tv',    123)).toBeNull();

    store.setStatus({
      tmdbId: 123,
      mediaType: 'tv',
      status: { inNest: false, inWishlist: true },
    });
    expect(store.getStatus('movie', 123)).toEqual({ inNest: true,  inWishlist: false });
    expect(store.getStatus('tv',    123)).toEqual({ inNest: false, inWishlist: true });
  });

  it('subscribeToKey fires for non-matching events on non-matching keys: NEVER', () => {
    const store = createMediaStatusStore();
    const listener = vi.fn();
    store.subscribeToKey(buildLibraryId(999, 'movie'), listener);

    store.setStatus({
      tmdbId: 1,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    store.setStatus({
      tmdbId: 999,
      mediaType: 'tv',
      status: { inNest: true, inWishlist: false },
    });

    expect(listener).not.toHaveBeenCalled();
  });

  it('subscribeToKey unsubscribe removes the listener', () => {
    const store = createMediaStatusStore();
    const listener = vi.fn();
    const unsub = store.subscribeToKey(buildLibraryId(603, 'movie'), listener);
    unsub();
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    expect(listener).not.toHaveBeenCalled();
  });

  it('subscribeAll fires BEFORE subscribeToKey on the same setStatus', () => {
    const store = createMediaStatusStore();
    const order: string[] = [];
    store.subscribeAll(() => order.push('all'));
    store.subscribeToKey(buildLibraryId(603, 'movie'), () => order.push('key'));

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(order).toEqual(['all', 'key']);
  });
});

describe('createMediaStatusStore — empty per-key set cleanup (§23.5)', () => {
  // The store internals are not exposed, but we can verify cleanup
  // via behavior: after a subscribe → unsubscribe → re-subscribe
  // cycle, the new subscription must fire on the next event. If the
  // store dropped the empty entry correctly, re-creation works.

  it('re-subscribing to a key after the last unsubscribe still works', () => {
    const store = createMediaStatusStore();
    const libraryId = buildLibraryId(603, 'movie');
    const a = vi.fn();
    const unsubA = store.subscribeToKey(libraryId, a);
    unsubA(); // last listener for this key removed

    const b = vi.fn();
    store.subscribeToKey(libraryId, b);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(a).not.toHaveBeenCalled(); // unsubscribed, no fire
    expect(b).toHaveBeenCalledTimes(1); // re-subscribed, fires
  });

  it('multiple subscribers on one key remain independent after partial unsubscribe', () => {
    const store = createMediaStatusStore();
    const libraryId = buildLibraryId(603, 'movie');
    const a = vi.fn();
    const b = vi.fn();
    const unsubA = store.subscribeToKey(libraryId, a);
    store.subscribeToKey(libraryId, b);
    unsubA();

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe('createMediaStatusStore — listener exception isolation (§8 Listener safety)', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('a throwing subscribeAll listener does NOT block other listeners', () => {
    const store = createMediaStatusStore();
    const thrower = vi.fn(() => { throw new Error('boom'); });
    const after   = vi.fn();
    store.subscribeAll(thrower);
    store.subscribeAll(after);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(thrower).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('a throwing subscribeToKey listener does NOT block other key listeners', () => {
    const store = createMediaStatusStore();
    const libraryId = buildLibraryId(603, 'movie');
    const thrower = vi.fn(() => { throw new Error('boom'); });
    const after   = vi.fn();
    store.subscribeToKey(libraryId, thrower);
    store.subscribeToKey(libraryId, after);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(thrower).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('a throwing subscribeAll listener does NOT block subscribeToKey listeners', () => {
    const store = createMediaStatusStore();
    const thrower = vi.fn(() => { throw new Error('boom'); });
    const keyAfter = vi.fn();
    store.subscribeAll(thrower);
    store.subscribeToKey(buildLibraryId(603, 'movie'), keyAfter);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(thrower).toHaveBeenCalledTimes(1);
    expect(keyAfter).toHaveBeenCalledTimes(1);
  });
});

describe('createMediaStatusStore — listener set snapshotting during iteration', () => {
  it('a listener that unsubscribes itself during its own fire does NOT skip a sibling', () => {
    const store = createMediaStatusStore();
    const events: string[] = [];
    let unsubA: () => void = () => {};

    // A unsubscribes itself; B should still fire on the SAME setStatus.
    const a = () => {
      events.push('a');
      unsubA();
    };
    const b = () => { events.push('b'); };

    unsubA = store.subscribeAll(a);
    store.subscribeAll(b);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(events).toEqual(['a', 'b']);

    // Second setStatus — A is gone, only B fires.
    events.length = 0;
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: false, inWishlist: true },
    });
    expect(events).toEqual(['b']);
  });

  it('a listener that subscribes a new listener during its own fire does NOT include the new listener in THIS fire', () => {
    const store = createMediaStatusStore();
    const events: string[] = [];

    const late = () => { events.push('late'); };
    const a = () => {
      events.push('a');
      store.subscribeAll(late); // added DURING iteration
    };

    store.subscribeAll(a);
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(events).toEqual(['a']); // 'late' did NOT fire on this round

    events.length = 0;
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: false, inWishlist: true },
    });
    expect(events).toEqual(['a', 'late']); // both fire on the next round
  });
});

describe('createMediaStatusStore — event payload correctness', () => {
  it('first observed event for a key carries previousStatus = null', () => {
    const store = createMediaStatusStore();
    let captured: MediaStatusEvent | null = null;
    store.subscribeAll((event) => { captured = event; });

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(captured).not.toBeNull();
    expect(captured!.previousStatus).toBeNull();
    expect(captured!.nextStatus).toEqual({ inNest: true, inWishlist: false });
    expect(captured!.tmdbId).toBe(603);
    expect(captured!.mediaType).toBe('movie');
  });

  it('subsequent event carries previousStatus = the previously-stored value', () => {
    const store = createMediaStatusStore();
    let captured: MediaStatusEvent | null = null;
    store.subscribeAll((event) => { captured = event; });

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: false, inWishlist: true },
    });

    expect(captured!.previousStatus).toEqual({ inNest: true, inWishlist: false });
    expect(captured!.nextStatus).toEqual({ inNest: false, inWishlist: true });
  });

  it('rollback event carries the optimistic value as previousStatus and the previous as nextStatus', () => {
    const store = createMediaStatusStore();
    const events: MediaStatusEvent[] = [];
    store.subscribeAll((event) => { events.push(event); });

    // Initial state: in Wishlist.
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: false, inWishlist: true },
    });
    // Optimistic: move to Nest.
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });
    // Rollback: back to Wishlist.
    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: false, inWishlist: true },
    });

    expect(events).toHaveLength(3);
    expect(events[2].previousStatus).toEqual({ inNest: true,  inWishlist: false });
    expect(events[2].nextStatus).toEqual    ({ inNest: false, inWishlist: true  });
  });
});

describe('createMediaStatusStore — subscription lifecycle (StrictMode mount/unmount/mount)', () => {
  // React 18 StrictMode in dev mounts effects, unmounts (cleanup),
  // then mounts again. These tests verify the store's subscribe /
  // unsubscribe contract does not accumulate listeners across such a
  // cycle — the actual StrictMode behavior is exercised at the React
  // layer, but the store-level guarantee (cleanup fully removes the
  // listener; re-subscribe restores it) is what makes it safe.

  it('subscribeAll: subscribe → unsubscribe → re-subscribe leaves exactly one active listener', () => {
    const store = createMediaStatusStore();
    const fired: number[] = [];
    const listener = () => { fired.push(1); };

    // Mount.
    const unsub1 = store.subscribeAll(listener);
    // Unmount (StrictMode cleanup).
    unsub1();
    // Re-mount.
    store.subscribeAll(listener);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    // Exactly one fire — not zero (re-subscribe worked), not two
    // (the unsubscribed listener did not linger).
    expect(fired).toHaveLength(1);
  });

  it('subscribeToKey: subscribe → unsubscribe → re-subscribe leaves exactly one active listener', () => {
    const store = createMediaStatusStore();
    const libraryId = buildLibraryId(603, 'movie');
    const fired: number[] = [];
    const listener = () => { fired.push(1); };

    const unsub1 = store.subscribeToKey(libraryId, listener);
    unsub1();
    store.subscribeToKey(libraryId, listener);

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(fired).toHaveLength(1);
  });

  it('repeated mount/unmount cycles do not accumulate subscribeAll listeners', () => {
    const store = createMediaStatusStore();
    let fireCount = 0;
    // Simulate 5 StrictMode-style mount/unmount cycles, each with a
    // fresh closure (as a real React effect would create).
    for (let i = 0; i < 5; i++) {
      const unsub = store.subscribeAll(() => { fireCount += 1; });
      unsub();
    }
    // One final live subscription.
    store.subscribeAll(() => { fireCount += 1; });

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    // Only the single un-cleaned-up listener fires; the 5 cycled-and-
    // unsubscribed listeners are gone.
    expect(fireCount).toBe(1);
  });

  it('repeated mount/unmount cycles do not accumulate subscribeToKey listeners', () => {
    const store = createMediaStatusStore();
    const libraryId = buildLibraryId(603, 'movie');
    let fireCount = 0;
    for (let i = 0; i < 5; i++) {
      const unsub = store.subscribeToKey(libraryId, () => { fireCount += 1; });
      unsub();
    }
    store.subscribeToKey(libraryId, () => { fireCount += 1; });

    store.setStatus({
      tmdbId: 603,
      mediaType: 'movie',
      status: { inNest: true, inWishlist: false },
    });

    expect(fireCount).toBe(1);
  });

  it('double-unsubscribe is safe (idempotent) and does not throw', () => {
    const store = createMediaStatusStore();
    const listener = () => {};
    const unsub = store.subscribeToKey(buildLibraryId(603, 'movie'), listener);
    expect(() => {
      unsub();
      unsub(); // second call — the empty-set entry is already gone
    }).not.toThrow();
  });
});
