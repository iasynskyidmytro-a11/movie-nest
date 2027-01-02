import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    movieCollection: { findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() },
  },
}));

import {
  discoverMoviesByYear,
  discoverTVByDecade,
  fetchMediaImages,
  getMovieDetails,
  runTmdbInBackground,
  TMDB_MAX_CONCURRENCY,
  TmdbHttpError,
  TmdbTimeoutError,
} from '@/lib/tmdb';
import { searchWithFallback } from '@/lib/media-search';
import { getCollectionWithRefresh } from '@/lib/movie-collection-service';
import { prisma } from '@/lib/prisma';

// The time limits of lib/tmdb.ts: 10 s for one HTTP attempt, 15 s for one call
// on the site, 60 s for one call of a maintenance script. The clock is a fake
// one and the jitter is 0. `fetch` is replaced by stand-ins that do what
// Node's fetch does with a signal: whatever is still awaited rejects with the
// signal's reason. The same against real connections:
// __tests__/infrastructure/tmdb-connections.test.ts.
//
// The queue of the client lives as long as the module, so every test ends with
// nothing in flight.

const OK_BODY = { id: 1 };

type Init = RequestInit & { signal: AbortSignal };
type StandIn = (init: Init) => Promise<Response>;

const untilAborted = ({ signal }: Init) =>
  new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));
const answer = (json: () => Promise<unknown>) => ({ ok: true, json }) as unknown as Response;

const good: StandIn = async () => answer(async () => OK_BODY);
const silent: StandIn = (init) => untilAborted(init);
const stallsInTheBody: StandIn = async (init) => answer(() => untilAborted(init));
const cutOff: StandIn = async () => answer(async () => { throw new TypeError('terminated'); });
const notJson: StandIn = async () => answer(async () => { throw new SyntaxError('Unexpected token <'); });
const refusal = (status: number, headers?: Record<string, string>): StandIn =>
  async () => new Response(null, { status, headers });

let fetchSpy: MockInstance<typeof fetch>;

// The first answers in order; the last one for every request after them.
function tmdbAnswers(...standIns: StandIn[]) {
  let next = 0;
  fetchSpy.mockImplementation((_url, init) => standIns[Math.min(next++, standIns.length - 1)](init as Init));
}

const sentFor = (id: number) => fetchSpy.mock.calls.filter(([url]) => String(url).includes(`/movie/${id}?`)).length;

// How a call ended and at which second of the fake clock.
function watch(call: Promise<unknown>) {
  const started = performance.now();
  const seen: { value?: unknown; error?: unknown; at?: number } = {};
  const end = () => { seen.at = (performance.now() - started) / 1000; };
  call.then((value) => { seen.value = value; end(); }, (error: unknown) => { seen.error = error; end(); });
  return seen;
}

const seconds = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);

beforeEach(() => {
  process.env.TMDB_API_TOKEN = 'test-token';
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  fetchSpy = vi.spyOn(globalThis, 'fetch');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.TMDB_API_TOKEN;
});

describe('one attempt', () => {
  it.each([
    ['no answer at all',                    silent],
    ['the headers, then a body that hangs', stallsInTheBody],
  ])('%s: cut off after 10 s and tried again', async (_what, standIn) => {
    tmdbAnswers(standIn, good);
    const call = watch(getMovieDetails(1));

    await seconds(9.9);
    expect(fetchSpy.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await seconds(0.1);
    expect(fetchSpy.mock.calls[0][1]?.signal?.aborted).toBe(true);

    await seconds(1);
    expect(call).toEqual({ value: OK_BODY, at: 11 });
  });

  it('an answer cut off in the middle is tried again like a network error', async () => {
    tmdbAnswers(cutOff, good);
    const call = watch(getMovieDetails(1));

    await seconds(1);
    expect(call).toEqual({ value: OK_BODY, at: 1 });
  });

  it('a whole answer that is not JSON is not asked for again', async () => {
    tmdbAnswers(notJson);

    await expect(getMovieDetails(1)).rejects.toBeInstanceOf(SyntaxError);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('one call', () => {
  it('on the site: TMDb silent - over after 15 s, with an error that no caller can take for a 404', async () => {
    tmdbAnswers(silent);
    const call = watch(getMovieDetails(1));

    await seconds(60);

    expect(call).toEqual({ at: 15, error: expect.any(TmdbTimeoutError) });
    expect(call.error).not.toBeInstanceOf(TmdbHttpError);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('in a script: TMDb silent - all four attempts are made, and a batch that waits in the queue is over after 60 s', async () => {
    tmdbAnswers(silent);
    // The calls are made deep inside the work, after an await, as in a script.
    const batch: ReturnType<typeof watch>[] = [];
    void runTmdbInBackground(async () => {
      await Promise.resolve();
      for (let id = 0; id < TMDB_MAX_CONCURRENCY * 2; id++) batch.push(watch(getMovieDetails(id)));
    });

    await seconds(120);

    // 4 attempts of 10 s and the pauses of 1, 2 and 4 s.
    expect(batch.slice(0, TMDB_MAX_CONCURRENCY).map((c) => c.at)).toEqual(Array(TMDB_MAX_CONCURRENCY).fill(47));
    expect(sentFor(0)).toBe(4);
    expect(batch.slice(TMDB_MAX_CONCURRENCY).map((c) => c.at)).toEqual(Array(TMDB_MAX_CONCURRENCY).fill(60));
    expect(batch.every((c) => c.error instanceof TmdbTimeoutError)).toBe(true);
  });
});

describe('the queue', () => {
  it('a call whose time runs out in the queue ends then and is never sent; the next one gets the slot', async () => {
    tmdbAnswers(silent);
    // Scripts hold every slot for 47 s, much longer than the site waits.
    const holders = Array.from({ length: TMDB_MAX_CONCURRENCY }, (_, i) => watch(runTmdbInBackground(() => getMovieDetails(100 + i))));
    const queued = watch(getMovieDetails(1));

    await seconds(15);
    expect(queued).toEqual({ at: 15, error: expect.any(TmdbTimeoutError) });

    await seconds(30);
    tmdbAnswers(good);
    const later = watch(getMovieDetails(2));
    await seconds(60);

    expect(holders.map((c) => c.at)).toEqual(Array(TMDB_MAX_CONCURRENCY).fill(47));
    expect(later).toEqual({ value: OK_BODY, at: 2 });
    expect(sentFor(1)).toBe(0);
  });

  it('a slot is given back when the aborted request has ended, not before: never more than the cap are open', async () => {
    let open = 0;
    let mostOpen = 0;
    const endsLate: StandIn = async (init) => {
      mostOpen = Math.max(mostOpen, ++open);
      try {
        return await untilAborted(init);
      } catch (reason) {
        await new Promise((r) => setTimeout(r, 2000));
        throw reason;
      } finally {
        open--;
      }
    };
    tmdbAnswers(endsLate);
    const first = Array.from({ length: TMDB_MAX_CONCURRENCY }, (_, i) => watch(getMovieDetails(100 + i)));
    const waiting = watch(runTmdbInBackground(() => getMovieDetails(1)));

    // Nobody waits for the late end: the error comes at 15 s.
    await seconds(15);
    expect(first.map((c) => c.at)).toEqual(Array(TMDB_MAX_CONCURRENCY).fill(15));
    expect(sentFor(1)).toBe(0);

    tmdbAnswers(good);
    await seconds(10);
    expect(waiting).toMatchObject({ value: OK_BODY });
    expect(waiting.at).toBeGreaterThan(15);
    expect(mostOpen).toBe(TMDB_MAX_CONCURRENCY);
    expect(open).toBe(0);
  });
});

describe.each([
  ['in seconds', '30'],
  ['as a date',  'Sun, 10 May 2026 09:00:30 GMT'],
])('Retry-After of 30 s, %s', (_form, value) => {
  const askedToWait30s = refusal(429, { 'Retry-After': value });

  beforeEach(() => { vi.setSystemTime(new Date('2026-05-10T09:00:00Z')); });

  it('longer than the time left: the refusal comes at once, nothing is waited for or sent again', async () => {
    tmdbAnswers(askedToWait30s, good);
    const call = watch(getMovieDetails(1));

    await seconds(0);
    expect(call).toMatchObject({ at: 0, error: { name: 'TmdbHttpError', status: 429 } });

    await seconds(60);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('that fits into the time of a script is waited out in full', async () => {
    tmdbAnswers(askedToWait30s, good);
    const call = watch(runTmdbInBackground(() => getMovieDetails(1)));

    await seconds(29.9);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await seconds(0.1);
    expect(call).toEqual({ value: OK_BODY, at: 30 });
  });
});

// Next.js renews an old entry of its cache in the background without the
// signal: such a request would have no limit and no place in the queue.
it.each([
  ['the images of a title',         () => fetchMediaImages(1, 'movie')],
  ['the top movies of a year',      () => discoverMoviesByYear({ year: 1999, sort: 'rating', voteCountGte: 100 })],
  ['the top series of a decade',    () => discoverTVByDecade({ decade: 1990, voteCountGte: 1000 })],
])("%s: asked for outside Next's cache, with the signal", async (_what, ask) => {
  tmdbAnswers(good);
  await ask();

  const init = fetchSpy.mock.calls[0][1];
  expect(init).not.toHaveProperty('next');
  expect(init).not.toHaveProperty('cache');
  expect(init?.signal).toBeInstanceOf(AbortSignal);
});

describe('the callers, while TMDb is silent', () => {
  it('the search answers with the local hits within the limit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{
      tmdbId: 603, mediaType: 'movie', title: 'The Matrix', overview: null, releaseDate: null,
      posterPath: null, tmdbRating: null, similarity: 0.92,
    }]);
    tmdbAnswers(silent);
    const search = watch(searchWithFallback({ query: 'matrix' }));

    await seconds(60);

    expect(search).toMatchObject({ at: 15, value: { source: 'db', results: [{ tmdbId: 603 }] } });
  });

  it('a stale franchise is returned as it is stored, neither marked as deleted nor dated as synced', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(prisma.movieCollection.findUnique, { partial: true }).mockResolvedValue({ id: 10, syncedAt: new Date(0), tmdbDeletedAt: null });
    tmdbAnswers(silent);
    const refresh = watch(getCollectionWithRefresh(10));

    await seconds(60);

    expect(refresh).toMatchObject({ at: 15, value: { kind: 'live', outcome: 'kept', row: { id: 10 } } });
    expect(prisma.movieCollection.update).not.toHaveBeenCalled();
    expect(prisma.movieCollection.upsert).not.toHaveBeenCalled();
  });
});
