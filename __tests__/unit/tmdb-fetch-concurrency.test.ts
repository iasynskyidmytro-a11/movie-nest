import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMovieDetails, TMDB_MAX_CONCURRENCY, TmdbHttpError } from '@/lib/tmdb';

// The p-limit semaphore wrapping `tmdbFetch` is a module-level singleton.
// We verify the cap by intercepting `fetch` with a manually-resolvable
// deferred and observing how many invocations land before slots free.
//
// Real timers — this test is about microtask scheduling, not delay.
//
// Each test fully drains its tasks before completing, since the limiter
// state persists across tests in the same file.

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const OK_BODY = { id: 1 };

function okResponse(): Response {
  return {
    ok: true,
    json: async () => OK_BODY,
  } as unknown as Response;
}

// Pump microtasks + a macrotask so p-limit's queue drains and any newly
// dispatched fetches register in our spy.
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  process.env.TMDB_API_TOKEN = 'test-token';
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.TMDB_API_TOKEN;
});

describe('tmdbFetch concurrency cap', () => {
  it(`initial dispatch is capped at TMDB_MAX_CONCURRENCY (=${TMDB_MAX_CONCURRENCY})`, async () => {
    const TOTAL = TMDB_MAX_CONCURRENCY * 5;
    const pending: Deferred<Response>[] = [];
    let fetchCount = 0;

    vi.spyOn(global, 'fetch').mockImplementation(() => {
      fetchCount++;
      const d = deferred<Response>();
      pending.push(d);
      return d.promise;
    });

    const all = Array.from({ length: TOTAL }, (_, i) => getMovieDetails(i));
    // Let p-limit dispatch its initial batch.
    await flush();

    // Cap holds: only TMDB_MAX_CONCURRENCY fetches dispatched, rest queued.
    expect(fetchCount).toBe(TMDB_MAX_CONCURRENCY);
    expect(pending.length).toBe(TMDB_MAX_CONCURRENCY);

    // Drain — resolve every pending wave so the test exits clean and the
    // limiter is idle for the next test.
    while (pending.length > 0) {
      const batch = pending.splice(0);
      batch.forEach((d) => d.resolve(okResponse()));
      await flush();
    }
    await Promise.all(all);
    expect(fetchCount).toBe(TOTAL);
  });

  it('fires N>CAP requests; all eventually complete with same total fetch count', async () => {
    const TOTAL = TMDB_MAX_CONCURRENCY * 3;
    const pending: Deferred<Response>[] = [];
    let fetchCount = 0;

    vi.spyOn(global, 'fetch').mockImplementation(() => {
      fetchCount++;
      const d = deferred<Response>();
      pending.push(d);
      return d.promise;
    });

    const all = Array.from({ length: TOTAL }, (_, i) => getMovieDetails(i));

    while (pending.length > 0 || fetchCount < TOTAL) {
      await flush();
      const batch = pending.splice(0);
      batch.forEach((d) => d.resolve(okResponse()));
    }
    // Final flush so the last batch's results propagate.
    await flush();

    const results = await Promise.all(all);
    expect(results).toHaveLength(TOTAL);
    results.forEach((r) => expect(r).toEqual(OK_BODY));
    expect(fetchCount).toBe(TOTAL);
  });

  it('cap is observable as a hard ceiling on simultaneous in-flight fetches', async () => {
    const TOTAL = TMDB_MAX_CONCURRENCY * 4;
    const pending: Deferred<Response>[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let fetchCount = 0;

    vi.spyOn(global, 'fetch').mockImplementation(() => {
      fetchCount++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const d = deferred<Response>();
      pending.push(d);
      // Decrement inFlight when the fetch promise resolves (matches the
      // moment p-limit will free the slot, modulo the json() microtask).
      return d.promise.then((res) => {
        inFlight--;
        return res;
      });
    });

    const all = Array.from({ length: TOTAL }, (_, i) => getMovieDetails(i));

    while (pending.length > 0 || fetchCount < TOTAL) {
      await flush();
      const batch = pending.splice(0);
      batch.forEach((d) => d.resolve(okResponse()));
    }
    await flush();
    await Promise.all(all);

    expect(maxInFlight).toBeLessThanOrEqual(TMDB_MAX_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(0);
    expect(fetchCount).toBe(TOTAL);
  });

  it('a failed call gives its slot back: the ones that wait still run, and so does a later one', async () => {
    const TOTAL = TMDB_MAX_CONCURRENCY * 3;
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async () => new Response(null, { status: 404 }));

    const results = await Promise.allSettled(Array.from({ length: TOTAL }, (_, i) => getMovieDetails(i)));

    expect(results.map((r) => r.status === 'rejected' && r.reason instanceof TmdbHttpError && r.reason.status)).toEqual(Array(TOTAL).fill(404));
    expect(fetchSpy).toHaveBeenCalledTimes(TOTAL);

    fetchSpy.mockResolvedValue(okResponse());
    await expect(getMovieDetails(1)).resolves.toEqual(OK_BODY);
  });

  // Next.js keeps what belongs to a request - the settings of its `fetch`
  // cache among it - in an AsyncLocalStorage. A call that waited must not run
  // with those of the call whose slot it got.
  it('a call that waited in the queue runs in the async context of its own caller', async () => {
    const caller = new AsyncLocalStorage<number>();
    const seen: Array<{ requested: number; caller: number | undefined }> = [];
    vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
      seen.push({ requested: Number(/\/movie\/(\d+)\?/.exec(String(url))?.[1]), caller: caller.getStore() });
      return okResponse();
    });

    const ids = Array.from({ length: TMDB_MAX_CONCURRENCY * 3 }, (_, i) => i);
    await Promise.all(ids.map((id) => caller.run(id, () => getMovieDetails(id))));

    expect(seen).toEqual(ids.map((id) => ({ requested: id, caller: id })));
  });
});
