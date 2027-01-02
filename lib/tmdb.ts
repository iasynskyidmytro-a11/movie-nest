import { AsyncLocalStorage } from 'node:async_hooks';
import pLimit from 'p-limit';
import { countEvent, mayWriteLine, noteTmdbFailure } from '@/lib/monitoring';
import { SettingError } from '@/lib/setting-error';
import type {
  TmdbCollection,
  TmdbImages,
  TmdbList,
  TmdbListItem,
  TmdbMovieDetails,
  TmdbPersonCombinedCredits,
  TmdbPersonDetails,
  TmdbPersonListItem,
  TmdbTVDetails,
  TmdbVideo,
  TmdbVideos,
  TmdbWatchProvidersResponse,
} from '@/types/tmdb';

const TMDB_BASE = 'https://api.themoviedb.org/3';

const pathOf = (endpoint: string): string => endpoint.split('?', 1)[0];

// Thrown on every non-2xx response (after the retries of a transient one).
// Callers check `err instanceof TmdbHttpError && err.status === 404`, not the
// message. The message keeps the "TMDb request failed: <status>" prefix that
// test regexes match. `endpoint` is the path without the query, which can hold
// what a person searched for (`pathOf`).
export class TmdbHttpError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly retryAfterMs: number | null;
  constructor(status: number, endpoint: string, retryAfterMs: number | null = null) {
    super(`TMDb request failed: ${status} (${pathOf(endpoint)})`);
    this.name = 'TmdbHttpError';
    this.status = status;
    this.endpoint = pathOf(endpoint);
    this.retryAfterMs = retryAfterMs;
  }
}

// Thrown when TMDb gave no complete answer in time. Not a TmdbHttpError: it has
// no status, so nothing can take it for a 404 and mark a title or a person
// deleted.
export class TmdbTimeoutError extends Error {
  constructor(limitMs: number, endpoint: string) {
    super(`TMDb request timed out: no complete answer within ${limitMs / 1000} s (${pathOf(endpoint)})`);
    this.name = 'TmdbTimeoutError';
  }
}

// ── Time limits ────────────────────────────────────────────────────────────
// ATTEMPT: from sending one HTTP request to the last byte of its answer.
// CALL: one call of a function below as a whole - the wait for a slot, every
// attempt and the pauses between them. What the site does in the background (a
// person or a franchise refreshed on the side) keeps this limit too: it takes
// slots from the people who wait for an answer.
const ATTEMPT_LIMIT_MS         = 10_000;
const CALL_LIMIT_MS            = 15_000;
const BACKGROUND_CALL_LIMIT_MS = 60_000;

const backgroundWork = new AsyncLocalStorage<true>();

// Gives every TMDb call made inside `work`, however deep, the long limit. For
// the maintenance scripts, which put whole batches into the queue at once and
// have nobody waiting. Never for code that runs in the site's process.
export function runTmdbInBackground<T>(work: () => T): T {
  return backgroundWork.run(true, work);
}

// ── Retry / backoff / concurrency configuration ────────────────────────────
// Up to 4 attempts, as far as the time limit of the call lets them.
// Jitter on every backoff keeps all requests refused with 429 from waking at
// the same instant and saturating TMDB again.
const MAX_RETRIES     = 3;
const BASE_BACKOFF_MS = 1_000;
const JITTER_MAX_MS   = 500;

// Process-wide cap on in-flight TMDb calls. TMDb allows ~40 req/s per source
// IP (not per API key, and the same on every tier). The cap bounds the calls in
// flight, not the calls per second: the faster TMDb answers, the higher the
// rate; the 429 handler covers the rest. More throughput means more instances
// (more IPs) - extra keys would not help and break TMDb's terms (ToU §1.C).
// Raise only after measuring. Read from process.env, not lib/env, so unit tests
// can import this without DATABASE_URL.
function readMaxConcurrency(): number {
  const raw = Number(process.env.TMDB_MAX_CONCURRENCY ?? 4);
  if (!Number.isFinite(raw) || raw < 1) {
    throw new SettingError('[tmdb] Invalid TMDB_MAX_CONCURRENCY. Must be a positive integer.');
  }
  return Math.floor(raw);
}
export const TMDB_MAX_CONCURRENCY = readMaxConcurrency();

// Shared by all callers, so a multi-user burst cannot cause its own 429 storm
// before the retry logic has anything to react to.
const limiter = pLimit(TMDB_MAX_CONCURRENCY);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function jitter(): number {
  return Math.random() * JITTER_MAX_MS;
}

function exponentialBackoffMs(attempt: number): number {
  return BASE_BACKOFF_MS * Math.pow(2, attempt) + jitter();
}

// The three forms of a date in HTTP: "Sun, 10 May 2026 09:00:12 GMT" and the
// obsolete "Sunday, 10-May-26 09:00:12 GMT" and "Sun May 10 09:00:12 2026",
// which means GMT too. The form is checked first, because `Date.parse` makes a
// date of almost anything: "-5" is one in 2001.
const HTTP_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? .+ \d\d:\d\d:\d\d (?:GMT|\d{4})$/;

function parseHttpDate(value: string): number | null {
  if (!HTTP_DATE.test(value)) return null;
  const ms = Date.parse(value.endsWith('GMT') ? value : `${value} GMT`);
  return Number.isNaN(ms) ? null : ms;
}

// The wait the server asks for by Retry-After, in seconds or as a date; null =
// it names none, or not in a form of HTTP. A date is counted from the server's
// own `Date`: from a clock of ours that runs ahead the wait would be too short.
function readRetryAfterMs(headers: Headers): number | null {
  const value = headers.get('Retry-After') ?? '';
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const until = parseHttpDate(value);
  if (until === null) return null;
  return Math.max(0, until - (parseHttpDate(headers.get('Date') ?? '') ?? Date.now()));
}

// How long to wait before the next attempt; null = trying again cannot help.
// The wait the server asks for is never shortened: asking earlier is refused
// again. One that does not fit into the time left is not started
// (`sendWithRetries`).
function retryPauseMs(err: unknown, attempt: number): number | null {
  if (err instanceof TmdbHttpError) {
    if (err.status !== 429 && err.status < 500) return null;
    if (err.retryAfterMs !== null) return err.retryAfterMs + jitter();
    return err.status === 429 ? BASE_BACKOFF_MS + jitter() : exponentialBackoffMs(attempt);
  }
  // The answer arrived whole and is not JSON.
  if (err instanceof SyntaxError) return null;
  // TCP reset, DNS, an answer cut off in the middle, an attempt out of time.
  return exponentialBackoffMs(attempt);
}

// `T` is what TMDb documents for the endpoint; the answer is not checked
// against it (types/tmdb.ts).
//
// The caller hears of the end of the time at once, also from the queue. The
// slot is given back only when the aborted request has ended, so that no more
// than TMDB_MAX_CONCURRENCY are ever open.
//
// No caching by Next.js (`next.revalidate`): it renews an old entry in the
// background without the signal, past the limits and the queue of this module.
async function tmdbFetch<T>(endpoint: string): Promise<T> {
  countEvent('tmdb.calls');
  try {
    const answer = await fetchInTime<T>(endpoint);
    countEvent('tmdb.ended.ok');
    return answer;
  } catch (err) {
    countEvent(`tmdb.ended.${endOf(err)}`);
    if (!(err instanceof SettingError)) noteTmdbFailure(err);
    throw err;
  }
}

/** How a failed call ended, for the counters (lib/monitoring/counter-names.ts). */
function endOf(err: unknown) {
  if (err instanceof TmdbTimeoutError) return 'timeout';
  if (err instanceof SettingError) return 'not_asked';
  if (err instanceof SyntaxError) return 'unreadable';
  if (!(err instanceof TmdbHttpError)) return 'no_answer';
  if (err.status === 404) return 'not_found';
  if (err.status === 429) return 'limited';
  if (err.status === 401 || err.status === 403) return 'token_refused';
  return err.status >= 500 ? 'server_error' : 'refused';
}

async function fetchInTime<T>(endpoint: string): Promise<T> {
  const limitMs = backgroundWork.getStore() ? BACKGROUND_CALL_LIMIT_MS : CALL_LIMIT_MS;
  const deadline = performance.now() + limitMs;
  const call = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const outOfTime = new TmdbTimeoutError(limitMs, endpoint);
      call.abort(outOfTime);
      reject(outOfTime);
    }, limitMs);
    limiter(() => sendWithRetries<T>(endpoint, call.signal, deadline))
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

async function sendWithRetries<T>(endpoint: string, call: AbortSignal, deadline: number): Promise<T> {
  const token = process.env.TMDB_API_TOKEN;
  if (!token) throw new SettingError('[tmdb] TMDB_API_TOKEN is not set');

  for (let attempt = 0; ; attempt++) {
    // Out of time in the queue or in a pause: nothing is sent any more.
    call.throwIfAborted();
    try {
      return await sendOnce<T>(endpoint, token, call);
    } catch (err) {
      const pauseMs = attempt < MAX_RETRIES ? retryPauseMs(err, attempt) : null;
      if (pauseMs === null || pauseMs >= deadline - performance.now()) throw err;
      const reason =
        err instanceof TmdbHttpError ? err.status
        : err instanceof TmdbTimeoutError ? 'no answer in time'
        : 'network error';
      countEvent(`tmdb.retries.${!(err instanceof TmdbHttpError) ? 'no_answer' : err.status === 429 ? 'limited' : 'server_error'}`);
      if (mayWriteLine(`[tmdbFetch] ${reason} - a request is repeated`)) {
        console.warn(
          `[tmdbFetch] ${reason} on ${pathOf(endpoint)} - retry ${attempt + 1}/${MAX_RETRIES} after ${Math.round(pauseMs)}ms`,
        );
      }
      await sleep(pauseMs);
    }
  }
}

async function sendOnce<T>(endpoint: string, token: string, call: AbortSignal): Promise<T> {
  countEvent('tmdb.attempts');
  const attempt = new AbortController();
  const timer = setTimeout(
    () => attempt.abort(new TmdbTimeoutError(ATTEMPT_LIMIT_MS, endpoint)),
    ATTEMPT_LIMIT_MS,
  );
  try {
    const res = await fetch(`${TMDB_BASE}${endpoint}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.any([call, attempt.signal]),
    });
    if (!res.ok) throw new TmdbHttpError(res.status, endpoint, readRetryAfterMs(res.headers));
    return await (res.json() as Promise<T>);
  } finally {
    clearTimeout(timer);
    // The body of a refusal is not read: without this it stays open.
    attempt.abort();
  }
}

export async function multiSearch(query: string): Promise<TmdbList<TmdbListItem>> {
  return tmdbFetch(
    `/search/multi?query=${encodeURIComponent(query)}&include_adult=false&language=en-US&page=1`
  );
}

// Typed searches for bulk import, which looks for one media type at a time
// (multiSearch would mix in people and the other type). Pass `year`
// (release year / first-air year) when known: it tells apart same-named
// titles from different years.
export async function searchMovieByTitle(
  query: string,
  year?: number,
): Promise<TmdbList<TmdbListItem>> {
  const params = new URLSearchParams({
    query,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
  });
  if (year != null) params.set('primary_release_year', String(year));
  return tmdbFetch(`/search/movie?${params.toString()}`);
}

export async function searchTvByTitle(
  query: string,
  year?: number,
): Promise<TmdbList<TmdbListItem>> {
  const params = new URLSearchParams({
    query,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
  });
  if (year != null) params.set('first_air_date_year', String(year));
  return tmdbFetch(`/search/tv?${params.toString()}`);
}

// Mixed movie + tv "trending of the week", for the /discover suggestions
// panel (fetched only when the user clicks Update). Returns the first TWO
// pages as one list: a page holds 20 entries, some of them people, so one
// page cannot fill the panel's 24 titles. Either page failing fails the
// call - a short list is never passed off as complete.
export async function fetchTrendingWeek(): Promise<TmdbList<TmdbListItem>> {
  const pages = await Promise.all(
    [1, 2].map((page) => tmdbFetch<TmdbList<TmdbListItem>>(`/trending/all/week?language=en-US&page=${page}`)),
  );
  return {
    results: pages.flatMap((page) => (Array.isArray(page?.results) ? page.results : [])),
  };
}

export async function getMovieDetails(tmdbId: number): Promise<TmdbMovieDetails> {
  return tmdbFetch(`/movie/${tmdbId}?append_to_response=credits,external_ids`);
}

export async function getTVDetails(tmdbId: number): Promise<TmdbTVDetails> {
  return tmdbFetch(`/tv/${tmdbId}?append_to_response=aggregate_credits,external_ids`);
}

// Franchise metadata and its full parts list, cached in `MovieCollection` by
// lib/movie-collection-service.ts. A 404 surfaces as TmdbHttpError so the
// cached row can be soft-deleted.
//
// `append_to_response=images` brings the posters in the same call: the
// default poster is auto-picked from them (`pickBestImage`), and the poster
// picker offers every language, so `include_image_language` is deliberately
// left out.
export async function getCollection(collectionId: number): Promise<TmdbCollection> {
  return tmdbFetch(`/collection/${collectionId}?language=en-US&append_to_response=images`);
}

// Every poster / backdrop / logo TMDB has for a title or a franchise: for the
// poster picker on /nest and /wishlist and for scripts/guide-images.ts.
export async function fetchMediaImages(
  tmdbId: number,
  mediaType: 'movie' | 'tv' | 'collection',
): Promise<TmdbImages> {
  // No `include_image_language` filter — the picker UI offers chips so the
  // user can narrow the set themselves, and pre-filtering at the API level
  // would hide options TMDB has but we'd never show.
  return tmdbFetch(`/${mediaType}/${tmdbId}/images`);
}

// Watch providers (JustWatch data via TMDb) for every region at once -
// `{ results: { US: { flatrate, rent, buy, link }, ... } }` - cached once per
// title and sliced to the user's region on read. Freshness lives in the DB
// (7-day TTL on `MediaItem.watchProvidersSyncedAt`).
export async function fetchWatchProviders(
  tmdbId: number,
  mediaType: 'movie' | 'tv',
): Promise<TmdbWatchProvidersResponse> {
  return tmdbFetch(`/${mediaType}/${tmdbId}/watch/providers`);
}

// TMDb's behaviour-based "more like this" list, for the "More like this"
// deep-dive. Page 1 only: the relevant titles come first and the UI shows one
// grid. `/recommendations`, NOT `/similar`: the latter is a genre+keyword
// match with six-figure result counts in near-random order. Do not swap them.
// Freshness lives in the DB (30-day TTL on `MediaItem.recommendationsSyncedAt`).
export async function fetchRecommendations(
  tmdbId: number,
  mediaType: 'movie' | 'tv',
): Promise<TmdbList<TmdbListItem>> {
  return tmdbFetch(`/${mediaType}/${tmdbId}/recommendations?language=en-US&page=1`);
}

// One page of TMDb's /movie/changes or /tv/changes: ids of titles changed in
// [start_date, end_date]. TMDb's limits: a window of at most 14 days, pages up
// to 500 (page=501 is HTTP 400), no filters besides the dates and the page.
// scripts/refresh-from-changes.ts chunks the dates and walks the pages.
export type TmdbChangesResponse = {
  results: Array<{ id: number }>;
  total_pages: number;
};

export async function fetchMovieChanges(opts: {
  start_date: string;   // YYYY-MM-DD
  end_date:   string;   // YYYY-MM-DD
  page?:      number;   // 1-indexed; defaults to 1
}): Promise<TmdbChangesResponse> {
  const page = opts.page ?? 1;
  return tmdbFetch(
    `/movie/changes?start_date=${opts.start_date}&end_date=${opts.end_date}&page=${page}`,
  );
}

export async function fetchTvChanges(opts: {
  start_date: string;
  end_date:   string;
  page?:      number;
}): Promise<TmdbChangesResponse> {
  const page = opts.page ?? 1;
  return tmdbFetch(
    `/tv/changes?start_date=${opts.start_date}&end_date=${opts.end_date}&page=${page}`,
  );
}

export async function getMovieVideos(tmdbId: number): Promise<TmdbVideos> {
  return tmdbFetch(`/movie/${tmdbId}/videos?language=en-US`);
}

// Top movies of a year by rating or revenue, 20 per page. Only the offline
// ranking scripts ask for them; the site reads what they stored.
export async function discoverMoviesByYear(args: {
  year: number;
  page?: number;
} & ({ sort: 'rating'; voteCountGte: number } | { sort: 'revenue' })): Promise<TmdbList<TmdbListItem>> {
  const page = args.page != null && args.page > 0 ? args.page : 1;
  const params = new URLSearchParams({
    primary_release_year: String(args.year),
    include_adult: 'false',
    language: 'en-US',
    page: String(page),
  });

  if (args.sort === 'rating') {
    params.set('sort_by', 'vote_average.desc');
    params.set('vote_count.gte', String(args.voteCountGte));
  } else {
    params.set('sort_by', 'revenue.desc');
    // Films that are still to come have invented revenues and would take places of the list.
    params.set('primary_release_date.lte', new Date().toISOString().slice(0, 10));
  }

  return tmdbFetch(`/discover/movie?${params.toString()}`);
}

export async function getTVVideos(tmdbId: number): Promise<TmdbVideos> {
  return tmdbFetch(`/tv/${tmdbId}/videos?language=en-US`);
}

// Top TV series first aired within a decade (`decade` = start year, 1980 for
// the 1980s), by rating above a vote floor so obscure 1-vote series cannot
// lead; the TV counterpart of `discoverMoviesByYear`.
export async function discoverTVByDecade(args: {
  decade:       number;
  voteCountGte: number;
  page?:        number;
}): Promise<TmdbList<TmdbListItem>> {
  const startYear = args.decade;
  const endYear   = args.decade + 9;
  const page      = args.page != null && args.page > 0 ? args.page : 1;
  const params = new URLSearchParams({
    'first_air_date.gte': `${startYear}-01-01`,
    'first_air_date.lte': `${endYear}-12-31`,
    sort_by:              'vote_average.desc',
    'vote_count.gte':     String(args.voteCountGte),
    include_adult:        'false',
    language:             'en-US',
    page:                 String(page),
  });

  return tmdbFetch(`/discover/tv?${params.toString()}`);
}

// The most voted or the highest grossing titles of a release year (movies), of the
// decade that starts with `year` (series) or, without a year, of all time.
export async function discoverTitles({ mediaType, by, year, voteCountGte, page }: {
  mediaType:    'movie' | 'tv';
  by:           'votes' | 'revenue';
  year:         number | null;
  voteCountGte: number;
  page:         number;
}): Promise<TmdbList<TmdbListItem>> {
  const params = new URLSearchParams({
    sort_by:          by === 'votes' ? 'vote_count.desc' : 'revenue.desc',
    'vote_count.gte': String(voteCountGte),
    include_adult:    'false',
    language:         'en-US',
    page:             String(page),
  });
  if (year != null && mediaType === 'movie') {
    params.set('primary_release_year', String(year));
  } else if (year != null) {
    params.set('first_air_date.gte', `${year}-01-01`);
    params.set('first_air_date.lte', `${year + 9}-12-31`);
  }

  return tmdbFetch(`/discover/${mediaType}?${params.toString()}`);
}

// `includeAdult`: also people whom TMDb flags as adult. Without it such a person is
// left out completely, also one who plays in ordinary films. Only for a caller that
// filters the answer itself (`searchTmdbPeople` in lib/people-search.ts).
export async function searchPerson(
  query: string,
  { includeAdult = false } = {},
): Promise<TmdbList<TmdbPersonListItem>> {
  return tmdbFetch(
    `/search/person?query=${encodeURIComponent(query)}&include_adult=${includeAdult}&language=en-US&page=1`
  );
}

export async function getPersonDetails(tmdbPersonId: number): Promise<TmdbPersonDetails> {
  return tmdbFetch(
    `/person/${tmdbPersonId}?append_to_response=external_ids&language=en-US`
  );
}

export async function getPersonCombinedCredits(tmdbPersonId: number): Promise<TmdbPersonCombinedCredits> {
  return tmdbFetch(`/person/${tmdbPersonId}/combined_credits?language=en-US`);
}

export interface TrailerMeta {
  trailerSite:        string;
  trailerKey:         string;
  trailerType:        string;
  trailerName:        string;
  trailerOfficial:    boolean;
  trailerPublishedAt: string | null;
}

type WellFormedVideo = TmdbVideo & { key: string; site: string; type: string };

function isWellFormedVideo(v: TmdbVideo | null | undefined): v is WellFormedVideo {
  return typeof v?.key === 'string' && typeof v.site === 'string' && typeof v.type === 'string';
}

function scoreVideo(v: TmdbVideo): number {
  let score = 0;
  if (v.site === 'YouTube')  score += 100;
  if (v.type === 'Trailer')  score += 50;
  if (v.official === true)   score += 25;
  if (v.iso_639_1 === 'en')  score += 10;
  return score;
}

// What the answer about a title's videos says of its trailer:
//   - the best of the listed videos;
//   - null: the title has none - the list is empty, or no video in it is usable;
//   - undefined: the answer does not tell. It is about another title, holds no
//     list, or an entry of it is malformed, also beside usable ones: that entry
//     may be the best trailer. Whatever is stored stays then, and the title does
//     not count as read in full.
export function readTrailer(tmdbId: number, videos: TmdbVideos | null | undefined): TrailerMeta | null | undefined {
  if (videos?.id !== tmdbId || !Array.isArray(videos.results)) return undefined;
  if (!videos.results.every(isWellFormedVideo)) return undefined;

  const candidates = videos.results.filter((v) => v.key && v.site && v.type);
  if (candidates.length === 0) return null;

  const sorted = [...candidates].sort((a, b) => {
    const scoreDiff = scoreVideo(b) - scoreVideo(a);
    if (scoreDiff !== 0) return scoreDiff;
    const aDate = a.published_at ?? '';
    const bDate = b.published_at ?? '';
    return bDate.localeCompare(aDate);
  });

  const best = sorted[0];
  return {
    trailerSite:        best.site,
    trailerKey:         best.key,
    trailerType:        best.type,
    trailerName:        best.name ?? '',
    trailerOfficial:    best.official ?? false,
    trailerPublishedAt: best.published_at ?? null,
  };
}
