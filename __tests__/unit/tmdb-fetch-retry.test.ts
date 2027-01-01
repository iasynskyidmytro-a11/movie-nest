import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { getMovieDetails, TmdbHttpError } from '@/lib/tmdb';
import { rememberEvents } from '../helpers/counted-events';

// `tmdbFetch` is private inside lib/tmdb.ts; we exercise it through a thin
// wrapper that does exactly one call to /movie/{id}. Counting fetch invocations
// is the cleanest way to assert retry behaviour at the boundary.
//
// All tests use vi.useFakeTimers() so retry sleeps don't actually pause the
// test run. Math.random is pinned to 0 to remove jitter — jitter has its own
// dedicated test that verifies the [0, JITTER_MAX_MS) range.

const OK_BODY = { id: 42, title: 'Fixture' };

function okResponse(body: unknown = OK_BODY): Response {
  return {
    ok: true,
    json: async () => body,
  } as unknown as Response;
}

function statusResponse(status: number, headers: Record<string, string> = {}): Response {
  return {
    ok: false,
    status,
    headers: new Headers(headers),
  } as unknown as Response;
}

let fetchSpy: MockInstance<typeof fetch>;

beforeEach(() => {
  process.env.TMDB_API_TOKEN = 'test-token';
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.TMDB_API_TOKEN;
});

const monitoring = rememberEvents();

describe('what is counted of a call', () => {
  const failed = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('FAKE'), { code }) });

  it.each<[string, Array<Response | Error>, Record<string, number>]>([
    ['an answer',                        [okResponse()],                                                     { attempts: 1, 'ended.ok': 1 }],
    ['429 twice, then an answer',        [statusResponse(429), statusResponse(429), okResponse()],           { attempts: 3, 'retries.limited': 2, 'ended.ok': 1 }],
    ['503 and a broken connection',      [statusResponse(503), failed('ECONNRESET'), okResponse()],          { attempts: 3, 'retries.server_error': 1, 'retries.no_answer': 1, 'ended.ok': 1 }],
    ['500 four times',                   Array(4).fill(statusResponse(500)),                                 { attempts: 4, 'retries.server_error': 3, 'ended.server_error': 1 }],
    ['429 four times',                   Array(4).fill(statusResponse(429)),                                 { attempts: 4, 'retries.limited': 3, 'ended.limited': 1 }],
    ['404',                              [statusResponse(404)],                                              { attempts: 1, 'ended.not_found': 1 }],
    ['a token that is refused',          [statusResponse(401)],                                              { attempts: 1, 'ended.token_refused': 1 }],
    ['another refusal',                  [statusResponse(422)],                                              { attempts: 1, 'ended.refused': 1 }],
    ['no connection at all',             Array(4).fill(failed('ECONNREFUSED')),                              { attempts: 4, 'retries.no_answer': 3, 'ended.no_answer': 1 }],
  ])('%s', async (_what, answers, expected) => {
    fetchSpy = vi.spyOn(global, 'fetch');
    for (const answer of answers) {
      if (answer instanceof Error) fetchSpy.mockRejectedValueOnce(answer);
      else fetchSpy.mockResolvedValueOnce(answer);
    }

    const call = getMovieDetails(42).then(() => null, (err: unknown) => err);
    await vi.advanceTimersByTimeAsync(30_000);
    const thrown = await call;

    const counted = Object.fromEntries(Object.entries(expected).map(([name, times]) => [`tmdb.${name}`, times]));
    expect(monitoring.counted('tmdb.')).toEqual({ 'tmdb.calls': 1, ...counted });
    // A failed connection does not say whom it was for: the client says it.
    expect(monitoring.fromTmdb).toEqual(thrown === null ? [] : [thrown]);
  });

  it('a token that is not set is no failure of TMDb', async () => {
    delete process.env.TMDB_API_TOKEN;

    await expect(getMovieDetails(42)).rejects.toThrow('TMDB_API_TOKEN');

    expect(monitoring.counted('tmdb.')).toEqual({ 'tmdb.calls': 1, 'tmdb.ended.not_asked': 1 });
    expect(monitoring.fromTmdb).toEqual([]);
  });

  it('the line of a repeat is asked for without the path, so that all of them are told together', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValueOnce(statusResponse(503)).mockResolvedValueOnce(okResponse());
    monitoring.answer.writes = false;

    const call = getMovieDetails(42);
    await vi.advanceTimersByTimeAsync(2000);
    await call;

    expect(monitoring.lines).toEqual(['[tmdbFetch] 503 - a request is repeated']);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('a monitoring that throws changes no answer and no error of TMDb, and the line of a repeat is written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    monitoring.answer.fails = true;
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValueOnce(statusResponse(503)).mockResolvedValueOnce(okResponse()).mockResolvedValueOnce(statusResponse(404));

    const call = getMovieDetails(42);
    await vi.advanceTimersByTimeAsync(2000);

    await expect(call).resolves.toEqual(OK_BODY);
    expect(console.warn).toHaveBeenCalledTimes(1);
    await expect(getMovieDetails(42)).rejects.toMatchObject({ name: 'TmdbHttpError', status: 404 });
  });
});

describe('tmdbFetch retry behaviour', () => {
  it('happy path — single OK, no retry', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(okResponse());

    const result = await getMovieDetails(42);

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  // One refusal, then a good answer: the call waits out the backoff (the
  // jitter is 0 here) and succeeds on the second try.
  it.each([
    ['429 with Retry-After: 2 - waits the 2s it asks for',              statusResponse(429, { 'Retry-After': '2' }),      2000],
    ['429 without Retry-After - falls back to BASE_BACKOFF_MS (1s)',    statusResponse(429),                              1000],
    ['429 with malformed Retry-After ("abc") - BASE_BACKOFF_MS (1s)',   statusResponse(429, { 'Retry-After': 'abc' }),    1000],
    ['429 with Retry-After: 12 - not shortened',                        statusResponse(429, { 'Retry-After': '12' }),     12_000],
    ['500 - exponential backoff, about 1s before the first retry',      statusResponse(500),                              1000],
  ])('%s, then OK', async (_what, refusal, backoffMs) => {
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(refusal)
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    await vi.advanceTimersByTimeAsync(backoffMs - 1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  // The clock of the app stands at 09:00:00 GMT; so does the server's, unless
  // its answer has a `Date` of its own.
  it.each<[string, number, Record<string, string>, number]>([
    ['a date',                                   429, { 'Retry-After': 'Sun, 10 May 2026 09:00:12 GMT' },    12_000],
    ['a date in the obsolete form of RFC 850',   429, { 'Retry-After': 'Sunday, 10-May-26 09:00:12 GMT' },   12_000],
    ['a date in the form of asctime, also GMT',  429, { 'Retry-After': 'Sun May 10 09:00:12 2026' },         12_000],
    ['a date, from a server whose clock is an hour behind ours',
      429, { 'Retry-After': 'Sun, 10 May 2026 08:00:12 GMT', Date: 'Sun, 10 May 2026 08:00:00 GMT' },        12_000],
    ['a date, with a 503',                       503, { 'Retry-After': 'Sun, 10 May 2026 09:00:12 GMT' },    12_000],
    ['seconds, with a 503',                      503, { 'Retry-After': '12' },                               12_000],
    ['a date that has passed',                   429, { 'Retry-After': 'Sun, 10 May 2026 08:59:00 GMT' },    0],
    ['a date that does not exist',               429, { 'Retry-After': 'Sun, 99 Foo 2026 09:00:12 GMT' },    1000],
    ['a number that is no wait ("-5")',          429, { 'Retry-After': '-5' },                               1000],
    ['a word and a number ("Sunday 5")',         429, { 'Retry-After': 'Sunday 5' },                         1000],
  ])('Retry-After is %s: the next attempt comes after exactly the wait it means', async (_what, status, headers, waitMs) => {
    vi.setSystemTime(new Date('2026-05-10T09:00:00Z'));
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(statusResponse(status, headers))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    if (waitMs > 0) {
      await vi.advanceTimersByTimeAsync(waitMs - 1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
    } else {
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    await expect(promise).resolves.toEqual(OK_BODY);
  });

  it('500 four times — retries exhausted, throws with status', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(statusResponse(500));

    // Attach the rejection matcher BEFORE advancing timers so vitest doesn't
    // see a brief unhandled-rejection between throw and assertion.
    const assertion = expect(getMovieDetails(42)).rejects.toThrow(
      /TMDb request failed: 500/,
    );
    // Backoffs: 1s, 2s, 4s — total 7s before final throw. Advance generously.
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    // 4 attempts total: initial + 3 retries.
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it('404 — permanent, no retry, throws immediately', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(statusResponse(404));

    await expect(getMovieDetails(42)).rejects.toThrow(/TMDb request failed: 404/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('401 — permanent (auth), no retry', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(statusResponse(401));

    await expect(getMovieDetails(42)).rejects.toThrow(/TMDb request failed: 401/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  // The typed error shape that call sites (refreshMediaItem, refreshPersonCache,
  // /api/media/[mediaType]/[tmdbId], etc.) branch on. The message keeps the
  // "TMDb request failed: <status>" prefix, which the scripts print.
  // The endpoint is the path alone: the query can hold what a person searched for.
  it('throws TmdbHttpError with status + endpoint on non-2xx', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(statusResponse(404));

    let caught: unknown;
    try { await getMovieDetails(42); } catch (e) { caught = e; }

    expect(caught).toBeInstanceOf(TmdbHttpError);
    expect((caught as TmdbHttpError).status).toBe(404);
    expect((caught as TmdbHttpError).endpoint).toBe('/movie/42');
    expect((caught as TmdbHttpError).name).toBe('TmdbHttpError');
    expect((caught as Error).message).toMatch(/^TMDb request failed: 404/);
  });

  it('TmdbHttpError carries the right status for non-404 codes too (401 / 500)', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(statusResponse(401));
    let caught401: unknown;
    try { await getMovieDetails(42); } catch (e) { caught401 = e; }
    expect(caught401).toBeInstanceOf(TmdbHttpError);
    expect((caught401 as TmdbHttpError).status).toBe(401);

    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(statusResponse(500));
    const assertion = expect(getMovieDetails(43)).rejects.toBeInstanceOf(TmdbHttpError);
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });

  it('network error once, then OK — recovers via exponential backoff', async () => {
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('network error all attempts — rethrows the original error', async () => {
    const netErr = new TypeError('fetch failed');
    fetchSpy = vi.spyOn(global, 'fetch').mockRejectedValue(netErr);

    const assertion = expect(getMovieDetails(42)).rejects.toThrow(/fetch failed/);
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it('jitter adds [0, 500) ms to every backoff', async () => {
    // Restore the random spy from beforeEach so we control it explicitly.
    vi.spyOn(Math, 'random').mockRestore();
    // Pin to 0.999 → jitter ≈ 499.5 ms (< 500).
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.999);

    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(statusResponse(429, { 'Retry-After': '1' }))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    // Without jitter we'd resolve at exactly 1000 ms; with max jitter we
    // need to wait up to 1500 ms. Advancing 999 must NOT resolve the retry.
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // Now advance to 1500 — covers 1000 base + 499 jitter.
    await vi.advanceTimersByTimeAsync(501);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(randSpy).toHaveBeenCalled();
  });
});
