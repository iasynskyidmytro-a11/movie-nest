import pLimit from 'p-limit';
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
  TmdbWatchProvidersResponse,
} from '@/types/tmdb';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';

// ── Typed TMDb error ────────────────────────────────────────────────────────
// Thrown by `tmdbFetchInner` on every non-2xx response (after retries for
// transient ones). Callers check `err instanceof TmdbHttpError &&
// err.status === 404`, not the message. The message keeps the
// "TMDb request failed: <status>" prefix that logs and test regexes match.
export class TmdbHttpError extends Error {
  readonly status: number;
  readonly endpoint: string;
  constructor(status: number, endpoint: string) {
    super(`TMDb request failed: ${status} (${endpoint})`);
    this.name = 'TmdbHttpError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

// ── Retry / backoff / concurrency configuration ────────────────────────────
// Up to 4 attempts; the worst case is about MAX_RETRIES × MAX_BACKOFF_MS ≈ 30s.
// Jitter on every backoff keeps all requests refused with 429 from waking at
// the same instant and saturating TMDB again.
const MAX_RETRIES     = 3;
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS  = 10_000;
const JITTER_MAX_MS   = 500;

// Process-wide cap on in-flight TMDb calls. TMDb allows ~40 req/s per source
// IP (not per API key, and the same on every tier); at 200-500 ms latency, 4
// in flight give ~8-20 req/s, and the 429 handler covers the rest. More
// throughput means more instances (more IPs) - extra keys would not help and
// break TMDb's terms (ToU §1.C). Raise only after measuring. Read from
// process.env, not lib/env, so unit tests can import this without DATABASE_URL.
function readMaxConcurrency(): number {
  const raw = Number(process.env.TMDB_MAX_CONCURRENCY ?? 4);
  if (!Number.isFinite(raw) || raw < 1) {
    throw new Error(
      `[tmdb] Invalid TMDB_MAX_CONCURRENCY="${process.env.TMDB_MAX_CONCURRENCY}". Must be a positive integer.`,
    );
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
  const base = Math.min(BASE_BACKOFF_MS * Math.pow(2, attempt), MAX_BACKOFF_MS);
  return base + jitter();
}

// TMDB sends Retry-After as integer seconds. Defensive parsing — fall back
// to BASE_BACKOFF_MS on missing/unparseable; clamp to MAX_BACKOFF_MS so a
// rogue "Retry-After: 999999" cannot stall us indefinitely.
function parseRetryAfterMs(header: string | null): number {
  if (!header) return BASE_BACKOFF_MS + jitter();
  const seconds = parseInt(header, 10);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return BASE_BACKOFF_MS + jitter();
  }
  return Math.min(seconds * 1000, MAX_BACKOFF_MS) + jitter();
}

// `T` is what TMDb documents for the endpoint; the answer is not checked
// against it (types/tmdb.ts).
async function tmdbFetch<T>(
  endpoint: string,
  options?: { revalidate?: number },
): Promise<T> {
  return limiter(() => tmdbFetchInner<T>(endpoint, options));
}

async function tmdbFetchInner<T>(
  endpoint: string,
  options?: { revalidate?: number },
): Promise<T> {
  const token = process.env.TMDB_API_TOKEN;
  if (!token) throw new Error('TMDB_API_TOKEN is not set');

  const init: RequestInit & { next?: { revalidate?: number } } = {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  };
  if (options?.revalidate != null) {
    init.next = { revalidate: options.revalidate };
  }

  const url = `${TMDB_BASE}${endpoint}`;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (err) {
      // Network-level failure (TCP reset, DNS, abort, …). Same exponential
      // backoff as 5xx — both are transient. If we've burned all attempts,
      // re-throw the original error so callers see the real cause.
      if (attempt < MAX_RETRIES) {
        const delay = exponentialBackoffMs(attempt);
        console.warn(
          `[tmdbFetch] network error on ${endpoint} - retry ${attempt + 1}/${MAX_RETRIES} after ${Math.round(delay)}ms`,
        );
        await sleep(delay);
        continue;
      }
      throw err;
    }

    if (res.ok) return res.json() as Promise<T>;

    // 429 — TMDB explicitly tells us how long to wait via Retry-After.
    if (res.status === 429 && attempt < MAX_RETRIES) {
      const delay = parseRetryAfterMs(res.headers.get('Retry-After'));
      console.warn(
        `[tmdbFetch] 429 on ${endpoint} - retry ${attempt + 1}/${MAX_RETRIES} after ${Math.round(delay)}ms`,
      );
      await sleep(delay);
      continue;
    }

    // 5xx — transient on TMDB's side. Retry with exponential backoff.
    if (res.status >= 500 && res.status < 600 && attempt < MAX_RETRIES) {
      const delay = exponentialBackoffMs(attempt);
      console.warn(
        `[tmdbFetch] ${res.status} on ${endpoint} - retry ${attempt + 1}/${MAX_RETRIES} after ${Math.round(delay)}ms`,
      );
      await sleep(delay);
      continue;
    }

    // 4xx (non-429) → permanent. Or retries exhausted on 5xx/429.
    throw new TmdbHttpError(res.status, endpoint);
  }

  // Loop body always returns or throws. This is unreachable but kept so
  // TypeScript doesn't widen the return type.
  throw new Error(`TMDb request failed: retries exhausted on ${endpoint}`);
}

export async function multiSearch(query: string): Promise<TmdbList<TmdbListItem>> {
  return tmdbFetch(
    `/search/multi?query=${encodeURIComponent(query)}&include_adult=false&language=en-US&page=1`
  );
}

// Typed searches for bulk import, which already knows the media type from the
// file name (multiSearch would mix in people and the other type). Pass `year`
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

// Every poster / backdrop / logo TMDB has for a title, for the poster picker
// on /nest and /wishlist. Cached for a day: poster lists rarely change.
export async function fetchMediaImages(
  tmdbId: number,
  mediaType: 'movie' | 'tv',
): Promise<TmdbImages> {
  // No `include_image_language` filter — the picker UI offers chips so the
  // user can narrow the set themselves, and pre-filtering at the API level
  // would hide options TMDB has but we'd never show.
  return tmdbFetch(`/${mediaType}/${tmdbId}/images`, { revalidate: 60 * 60 * 24 });
}

// Watch providers (JustWatch data via TMDb) for every region at once -
// `{ results: { US: { flatrate, rent, buy, link }, ... } }` - cached once per
// title and sliced to the user's region on read. No `revalidate`: freshness
// lives in the DB (7-day TTL on `MediaItem.watchProvidersSyncedAt`).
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
// No `revalidate`: freshness lives in the DB (30-day TTL on
// `MediaItem.recommendationsSyncedAt`); Next's cache dies on redeploy.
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

// Works for any TMDB image path despite the name: posters, profile photos and
// backdrops share one CDN and size grammar. Sizes: `'w92'` list-row
// thumbnails, `'w300'` the smallest backdrop, `'w1280'` a wide backdrop
// banner (backdrops only), `'original'` full resolution.
export type PosterSize = 'w92' | 'w154' | 'w185' | 'w300' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original';

export function buildPosterUrl(
  path: string | null | undefined,
  size: PosterSize = 'w500',
): string | undefined {
  if (!path) return undefined;
  return `${TMDB_IMAGE_BASE}/${size}${path}`;
}

export async function getMovieVideos(tmdbId: number): Promise<TmdbList<TmdbVideo>> {
  return tmdbFetch(`/movie/${tmdbId}/videos?language=en-US`);
}

// Top movies of a year by rating, revenue or votes, 20 per page. Cached for
// 24h: past years are stable and this year's movement is negligible here.
// `sort: 'votes'` - the most-voted, same vote floor as 'rating': the ranking
// builder adds them to the top-rated before weighting (lib/ranking-service.ts),
// so a film rated a little lower by many thousands is not missed.
export async function discoverMoviesByYear(args: {
  year: number;
  sort: 'rating' | 'revenue' | 'votes';
  voteCountGte?: number;
  page?: number;
}): Promise<TmdbList<TmdbListItem>> {
  const page = args.page != null && args.page > 0 ? args.page : 1;
  const params = new URLSearchParams({
    primary_release_year: String(args.year),
    include_adult: 'false',
    language: 'en-US',
    page: String(page),
  });

  if (args.sort === 'rating' || args.sort === 'votes') {
    params.set('sort_by', args.sort === 'rating' ? 'vote_average.desc' : 'vote_count.desc');
    params.set('vote_count.gte', String(args.voteCountGte ?? 500));
  } else {
    params.set('sort_by', 'revenue.desc');
  }

  return tmdbFetch(`/discover/movie?${params.toString()}`, { revalidate: 86400 });
}

export async function getTVVideos(tmdbId: number): Promise<TmdbList<TmdbVideo>> {
  return tmdbFetch(`/tv/${tmdbId}/videos?language=en-US`);
}

// Top TV series first aired within a decade (`decade` = start year, 1980 for
// the 1980s), by rating above a vote floor so obscure 1-vote series cannot
// lead; the TV counterpart of `discoverMoviesByYear`. The floor defaults to
// 200 (lower than movies' 500: the TV corpus is smaller). `sortBy: 'votes'`
// gives the most-voted instead (see `discoverMoviesByYear`). Cached for 24h.
export async function discoverTVByDecade(args: {
  decade:        number;
  voteCountGte?: number;
  page?:         number;
  sortBy?:       'rating' | 'votes';
}): Promise<TmdbList<TmdbListItem>> {
  const startYear = args.decade;
  const endYear   = args.decade + 9;
  const page      = args.page != null && args.page > 0 ? args.page : 1;
  const params = new URLSearchParams({
    'first_air_date.gte': `${startYear}-01-01`,
    'first_air_date.lte': `${endYear}-12-31`,
    sort_by:              args.sortBy === 'votes' ? 'vote_count.desc' : 'vote_average.desc',
    'vote_count.gte':     String(args.voteCountGte ?? 200),
    include_adult:        'false',
    language:             'en-US',
    page:                 String(page),
  });

  return tmdbFetch(`/discover/tv?${params.toString()}`, { revalidate: 86400 });
}

// ─── People ───────────────────────────────────────────────────────────────────

export async function searchPerson(query: string): Promise<TmdbList<TmdbPersonListItem>> {
  return tmdbFetch(
    `/search/person?query=${encodeURIComponent(query)}&include_adult=false&language=en-US&page=1`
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

// Score a single video candidate — higher is better.
function scoreVideo(v: TmdbVideo): number {
  let score = 0;
  if (v.site === 'YouTube')  score += 100;
  if (v.type === 'Trailer')  score += 50;
  if (v.official === true)   score += 25;
  // Prefer English; iso_639_1 field present on video objects
  if (v.iso_639_1 === 'en')  score += 10;
  return score;
}

/**
 * Pick the best trailer from a TMDb videos response.
 * Returns null if no suitable candidate is found.
 */
export function pickBestTrailer(videosResponse: TmdbList<TmdbVideo> | null): TrailerMeta | null {
  const results = videosResponse?.results ?? [];
  if (results.length === 0) return null;

  // Filter: must have a key and be on YouTube or at least have a key
  const candidates = results.filter(
    (v): v is TmdbVideo & { key: string; site: string; type: string } => Boolean(v.key && v.site && v.type),
  );
  if (candidates.length === 0) return null;

  // Sort by score desc, then by published_at desc (newest first) as tiebreaker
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
