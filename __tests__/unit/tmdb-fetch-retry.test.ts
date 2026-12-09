import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMovieDetails, TmdbHttpError } from '@/lib/tmdb';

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

let fetchSpy: ReturnType<typeof vi.spyOn>;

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

describe('tmdbFetch retry behaviour', () => {
  it('happy path — single OK, no retry', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(okResponse());

    const result = await getMovieDetails(42);

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('429 with Retry-After honored, then OK', async () => {
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(statusResponse(429, { 'Retry-After': '2' }))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    // Retry-After: 2 → 2000 ms backoff (jitter 0).
    await vi.advanceTimersByTimeAsync(2000);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('429 without Retry-After — falls back to BASE_BACKOFF_MS (1s)', async () => {
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(statusResponse(429))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('429 with malformed Retry-After ("abc") falls back to BASE_BACKOFF_MS', async () => {
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(statusResponse(429, { 'Retry-After': 'abc' }))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('429 with Retry-After: 999999 caps at MAX_BACKOFF_MS (10s)', async () => {
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(statusResponse(429, { 'Retry-After': '999999' }))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    // Should be capped at 10_000 ms — anything beyond is irrelevant.
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('500 once, then OK — exponential backoff (~1s on first retry)', async () => {
    fetchSpy = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(statusResponse(500))
      .mockResolvedValueOnce(okResponse());

    const promise = getMovieDetails(42);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual(OK_BODY);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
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

  // REFACTORING #9 — verifies the typed error shape that call sites
  // (refreshMediaItem, refreshPersonCache, /api/media/[type]/[id], etc.)
  // now branch on. Keeps the legacy "TMDb request failed: <status>" prefix
  // for log/grep compatibility.
  it('throws TmdbHttpError with status + endpoint on non-2xx', async () => {
    fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(statusResponse(404));

    let caught: unknown;
    try { await getMovieDetails(42); } catch (e) { caught = e; }

    expect(caught).toBeInstanceOf(TmdbHttpError);
    expect((caught as TmdbHttpError).status).toBe(404);
    expect((caught as TmdbHttpError).endpoint).toBe('/movie/42?append_to_response=credits,external_ids');
    expect((caught as TmdbHttpError).name).toBe('TmdbHttpError');
    // Legacy message prefix preserved.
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
