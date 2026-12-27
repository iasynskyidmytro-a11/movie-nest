// Offline ranking-snapshot builder and the only writer of TopMovieRanking.
// Runs from maintenance scripts, never from request handlers; runtime
// endpoints only read the table.
//
// Pipeline per (year, sort):
//   1. fetch TMDB discover pages: revenue - up to 5 (100 candidates, in
//      TMDB's order); rating - up to 5 top-rated plus up to 10 most-voted,
//      ordered by `rankByWeightedRating`, the first 100 kept
//   2. ensure each candidate's MediaItem exists / is enriched
//   3. DELETE + INSERT into TopMovieRanking in one transaction
//
// Idempotent; the transaction rules out torn writes, and unique constraints
// on (year, sort, rank) and (year, sort, tmdbId, mediaType) catch logic bugs.

import { prisma } from '@/lib/prisma';
import { discoverMoviesByYear, discoverTVByDecade, TmdbHttpError } from '@/lib/tmdb';
import {
  getOrCreateMediaItem,
  enrichExistingMediaItem,
  type LibraryStatus,
  type MediaTypeKey,
} from '@/lib/media-item-service';

export type RankingSort = 'rating' | 'revenue';

// TV supports 'rating' only - TMDB has no revenue data for series. Checked at
// every public entry point, so a bad combination throws instead of returning
// a confusing empty result.
function assertSortCompatibleWithMediaType(
  mediaType: MediaTypeKey,
  sort:      RankingSort,
): void {
  if (mediaType === 'tv' && sort !== 'rating') {
    throw new Error(
      `Invalid (mediaType, sort) - got tv/${sort}, only 'rating' is supported for TV`,
    );
  }
}

const MAX_PAGES        = 5;   // 5 × 20 = 100 candidates target
const PAGE_SIZE        = 20;  // TMDB /discover/movie default page size
const MAX_CANDIDATES   = 100;
// Rating snapshots also take the most-voted titles (up to 10 pages = 200),
// so a title rated a little lower by many thousands can win its place.
const MOST_VOTED_PAGES = 10;
// The entry bar of a movie rating snapshot (TMDB `vote_count.gte`; the
// default in discoverMoviesByYear is 500). At 500 older years have almost
// nothing to rank (1960: 18 titles) and their top 100 misses the classics;
// at 100 they fill up, while the weighted rating keeps 100-vote titles out
// of the top 10. Series keep TMDB's 200.
const MOVIE_RATING_VOTE_FLOOR = 100;

// ─── weighted rating ──────────────────────────────────────────────────────────
// Rating tops order by a weighted rating, not the bare average, so a fresh
// title with a few hundred enthusiastic votes cannot lead:
//
//   WR = v / (v + m) · R  +  m / (v + m) · C
//
//   R - the title's average rating, v - its votes (capped, see below),
//   C - the pool's mean rating, m - the pool's median votes.
//
// C and m come from the pool, so one rule fits a 1950s decade (hundreds of
// votes) and a recent year (thousands). A smaller m (a fixed 300, half the
// median) lets fandom-rated titles with a few hundred votes back to the top.
//
// Votes count only up to WEIGHTED_VOTE_CAP: past it a rating is settled and
// more votes must not lift it - the tops rank quality, not popularity.
// Without the cap a pool of widely voted titles turns into a popularity
// sort; with it, a pool entirely past the cap orders by rating.
//
// Ties: more votes first, then the pool's order (the sort is stable). A
// title without numbers counts as the pool's mean with no votes.
//
// The all-time movie top is the one rating top with a rule of its own: see
// "All-time movie rating" below.
const WEIGHTED_VOTE_CAP = 10_000;

export interface RatedEntry {
  rating: number | null;
  votes:  number | null;
}

export function weightedRating(rating: number, votes: number, m: number, c: number): number {
  return votes + m > 0 ? (votes / (votes + m)) * rating + (m / (votes + m)) * c : rating;
}

export function rankByWeightedRating<T extends RatedEntry>(pool: readonly T[]): T[] {
  const known = pool.filter(
    (p): p is T & { rating: number; votes: number } => p.rating != null && p.votes != null && p.votes > 0,
  );
  if (known.length === 0) return pool.slice();
  const c = known.reduce((sum, p) => sum + p.rating, 0) / known.length;
  const votes = known.map((p) => p.votes).sort((a, b) => a - b);
  const mid = Math.floor(votes.length / 2);
  const m = votes.length % 2 ? votes[mid] : (votes[mid - 1] + votes[mid]) / 2;
  return pool
    .map((p) => {
      const v = p.votes ?? 0;
      return { p, v, score: weightedRating(p.rating ?? c, Math.min(v, WEIGHTED_VOTE_CAP), m, c) };
    })
    .sort((a, b) => b.score - a.score || b.v - a.v)
    .map((x) => x.p);
}
const MAX_RETRIES      = 3;
const BACKOFF_MS       = [1000, 2000, 4000];

// ─── retry helper ─────────────────────────────────────────────────────────────
// Retries TMDB 429 and likely-transient network failures only; other errors
// propagate at once. tmdbFetchInner already retries 429 / 5xx, so this is a
// deliberate outer retry: a snapshot rebuild would rather wait than fail.
function isRetryable(err: unknown): boolean {
  if (err instanceof TmdbHttpError && err.status === 429) return true;
  const msg = err instanceof Error ? err.message : String(err);
  // Node fetch + DNS layer signatures for transient failures
  if (/\b(ECONN|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|UND_ERR|fetch failed|network|timeout)\b/i.test(msg)) {
    return true;
  }
  return false;
}

async function withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || attempt === MAX_RETRIES) throw err;
      const delay = BACKOFF_MS[attempt] ?? BACKOFF_MS[BACKOFF_MS.length - 1];
      console.warn(
        `[ranking-service] ${label} - retryable error (attempt ${attempt + 1}/${MAX_RETRIES + 1}): ${
          err instanceof Error ? err.message : String(err)
        }. Backing off ${delay}ms.`,
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

// ─── candidate collection ─────────────────────────────────────────────────────
// Walks discover pages until one returns fewer than PAGE_SIZE rows (end of
// data), saving TMDB calls on sparse windows.
//
// `year` is the release year for movies; for tv it is the decade start
// (1980 → "1980s"), expanded to a first_air_date range in discoverTVByDecade.
interface PoolEntry extends RatedEntry {
  tmdbId: number;
}

// One discover pass: `order` is the TMDB sort (the snapshot's own sort, or
// 'votes' - the most-voted titles under the same vote floor).
async function collectPass(
  year:      number,
  mediaType: MediaTypeKey,
  order:     RankingSort | 'votes',
  maxPages:  number,
): Promise<PoolEntry[]> {
  const out: PoolEntry[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const response = await withRetry(
      () =>
        mediaType === 'movie'
          ? order === 'revenue'
            ? discoverMoviesByYear({ year, sort: order, page })
            : discoverMoviesByYear({ year, sort: order, page, voteCountGte: MOVIE_RATING_VOTE_FLOOR })
          : order === 'votes'
            ? discoverTVByDecade({ decade: year, page, sortBy: 'votes' })
            : discoverTVByDecade({ decade: year, page }),
      `discover ${mediaType}/${year}/${order} page=${page}`,
    );
    const results = Array.isArray(response?.results) ? response.results : [];
    for (const r of results) {
      if (typeof r?.id !== 'number') continue;
      out.push({
        tmdbId: r.id,
        rating: typeof r.vote_average === 'number' ? r.vote_average : null,
        votes:  typeof r.vote_count === 'number' ? r.vote_count : null,
      });
    }
    if (results.length < PAGE_SIZE) break;
    // Revenue keeps TMDB's order, so it needs no more than it will keep.
    if (order === 'revenue' && out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

async function collectCandidates(
  year:      number,
  mediaType: MediaTypeKey,
  sort:      RankingSort,
): Promise<number[]> {
  // Rating: the top-rated and the most-voted together, ordered by weighted
  // rating. A failed page throws (after retries) - the caller writes nothing
  // and the previous snapshot stays.
  const pool =
    sort === 'rating'
      ? [
          ...(await collectPass(year, mediaType, 'rating', MAX_PAGES)),
          ...(await collectPass(year, mediaType, 'votes', MOST_VOTED_PAGES)),
        ]
      : await collectPass(year, mediaType, sort, MAX_PAGES);

  // Dedupe preserving order — TMDB occasionally returns the same id on
  // adjacent pages near boundaries, and the two rating passes overlap.
  // Without this the unique constraint on (year, sort, tmdbId, mediaType)
  // would reject the entire createMany batch.
  const unique: PoolEntry[] = [];
  const seen = new Set<number>();
  for (const p of pool) {
    if (seen.has(p.tmdbId)) continue;
    seen.add(p.tmdbId);
    unique.push(p);
  }
  return (sort === 'rating' ? rankByWeightedRating(unique) : unique)
    .slice(0, MAX_CANDIDATES)
    .map((p) => p.tmdbId);
}

// ─── MediaItem ensure pass ────────────────────────────────────────────────────
// There is no foreign key (TopMovieRanking is a soft reference), but the read
// path joins on (tmdbId, mediaType), so a missing MediaItem would show as a
// hole. One candidate's failure skips only that id. enrichExistingMediaItem
// never overwrites populated fields.
async function ensureCatalogRow(
  tmdbId:    number,
  mediaType: MediaTypeKey,
): Promise<boolean> {
  try {
    const existing = await prisma.mediaItem.findUnique({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
      select: { id: true },
    });
    if (existing) {
      await enrichExistingMediaItem(tmdbId, mediaType);
    } else {
      await getOrCreateMediaItem(tmdbId, mediaType);
    }
    return true;
  } catch (err) {
    console.error(
      `[ranking-service] catalog ensure failed for tmdb=${tmdbId} mediaType=${mediaType}:`,
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

// ─── public API ───────────────────────────────────────────────────────────────

export interface BuildYearSnapshotResult {
  year:            number;
  mediaType:       MediaTypeKey;
  sort:            RankingSort;
  candidates:      number;
  inserted:        number;
  catalogFailures: number;
  skipped:         boolean; // true when TMDB returned no rows and nothing was written
}

/**
 * Rebuild the TopMovieRanking snapshot for one (year, mediaType, sort).
 * `year` is a release year for movies and a decade start for tv (1980 ↦
 * "1980s").
 *
 *   - empty TMDB response → no DB writes (existing rows untouched)
 *   - partial dataset (<100 candidates) → inserts what was found
 *   - duplicate tmdbIds in TMDB response → deduplicated before insert
 *   - existing snapshot for (year, mediaType, sort) → atomically replaced
 */
export async function buildYearSnapshot(args: {
  year:      number;
  mediaType: MediaTypeKey;
  sort:      RankingSort;
}): Promise<BuildYearSnapshotResult> {
  const { year, mediaType, sort } = args;
  assertSortCompatibleWithMediaType(mediaType, sort);

  const tmdbIds = await collectCandidates(year, mediaType, sort);

  if (tmdbIds.length === 0) {
    // No-op: TMDB returned nothing. Don't wipe a previously-good snapshot
    // just because this run came up empty (could be sparse window OR upstream
    // outage; we can't distinguish).
    return {
      year,
      mediaType,
      sort,
      candidates: 0,
      inserted: 0,
      catalogFailures: 0,
      skipped: true,
    };
  }

  // Sequential, to keep the TMDB call rate predictable.
  const usableTmdbIds: number[] = [];
  let catalogFailures = 0;
  for (const tmdbId of tmdbIds) {
    const ok = await ensureCatalogRow(tmdbId, mediaType);
    if (ok) usableTmdbIds.push(tmdbId);
    else catalogFailures++;
  }

  // Revenue snapshots drop titles with NULL/zero revenue: TMDB's
  // sort_by=revenue.desc pads sparse early years with NULL-revenue rows, and a
  // "Top Grossing" list of films without box-office data misleads. One batched
  // query; rank order is kept. Rating snapshots are gated by the vote floors
  // at TMDB level instead.
  let filteredTmdbIds = usableTmdbIds;
  if (mediaType === 'movie' && sort === 'revenue' && usableTmdbIds.length > 0) {
    const valid = await prisma.mediaItem.findMany({
      where:  {
        tmdbId:    { in: usableTmdbIds },
        mediaType: 'movie',
        // `gt: 0` covers both NULL (excluded by SQL three-valued logic on
        // strict comparison) and explicit 0, in a single predicate.
        revenue:   { gt: 0 },
        // Don't include soft-deleted titles in newly-built snapshots — they'd
        // just be filtered at read time anyway, leaving rank-number holes.
        tmdbDeletedAt: null,
      },
      select: { tmdbId: true },
    });
    const validSet = new Set(valid.map((m) => m.tmdbId));
    filteredTmdbIds = usableTmdbIds.filter((id) => validSet.has(id));
  }

  const rows = filteredTmdbIds.slice(0, MAX_CANDIDATES).map((tmdbId, idx) => ({
    year,
    sort,
    rank: idx + 1,
    tmdbId,
    mediaType,
  }));

  // Atomic replace: either the new snapshot is fully visible or the old one
  // stays. `mediaType` in deleteMany matters: 1990 is both a movie year and a
  // tv decade start, and one rebuild must not wipe the other's snapshot.
  await prisma.$transaction([
    prisma.topMovieRanking.deleteMany({ where: { year, sort, mediaType } }),
    prisma.topMovieRanking.createMany({ data: rows }),
  ]);

  return {
    year,
    mediaType,
    sort,
    candidates: tmdbIds.length,
    inserted: rows.length,
    catalogFailures,
    skipped: false,
  };
}

// ─── Read-side helper ─────────────────────────────────────────────────────────
// DB-only, never calls TMDB; on a snapshot miss the caller decides whether to
// fall back. Selects only the MediaItem fields the /top-by-year UI uses, to
// keep the contract and the payload of up to 100 rows small.

export interface RankingMediaItem {
  tmdbId:        number;
  title:         string;
  releaseDate:   string | null;
  posterPath:    string | null;
  backdropPath:  string | null;
  tmdbRating:    number | null;
  tmdbVoteCount: number | null;
  overview:      string | null;
  revenue:       bigint | null;
}

export interface RankingSnapshotEntry {
  tmdbId:    number;
  rank:      number;
  mediaItem: RankingMediaItem;
}

/**
 * The snapshot for a (year, sort) pair with its MediaItems, in rank order.
 *
 * Returns `null` when no snapshot exists (the caller may fall back to TMDB
 * discover), otherwise up to `limit` entries. A row whose MediaItem is
 * missing is dropped instead of showing as a hole (the backfill creates the
 * MediaItem first, so this should not happen). Two queries, no N+1.
 */
export async function getTopMoviesByYear(args: {
  year:      number;
  mediaType: MediaTypeKey;
  sort:      RankingSort;
  limit:     number;
}): Promise<RankingSnapshotEntry[] | null> {
  const { year, mediaType, sort, limit } = args;
  assertSortCompatibleWithMediaType(mediaType, sort);

  const rankingRows = await prisma.topMovieRanking.findMany({
    where:   { year, sort, mediaType },
    orderBy: { rank: 'asc' },
    take:    limit,
    select:  { tmdbId: true, rank: true },
  });

  if (rankingRows.length === 0) return null;

  const tmdbIds = rankingRows.map((r) => r.tmdbId);

  const mediaItems = await prisma.mediaItem.findMany({
    where: {
      tmdbId: { in: tmdbIds },
      mediaType,
      // Discovery filter — soft-deleted titles drop out of public rankings.
      // Note: existing snapshot rows still reference these tmdbIds, but
      // they'll just be missing from the joined output (rank-number gap).
      tmdbDeletedAt: null,
    },
    select: {
      tmdbId:        true,
      title:         true,
      releaseDate:   true,
      posterPath:    true,
      backdropPath:  true,
      tmdbRating:    true,
      tmdbVoteCount: true,
      overview:      true,
      revenue:       true,
    },
  });

  const byTmdbId = new Map<number, RankingMediaItem>();
  for (const m of mediaItems) byTmdbId.set(m.tmdbId, m);

  const out: RankingSnapshotEntry[] = [];
  for (const r of rankingRows) {
    const mi = byTmdbId.get(r.tmdbId);
    if (!mi) continue; // defensive: snapshot row points to absent MediaItem
    out.push({ tmdbId: r.tmdbId, rank: r.rank, mediaItem: mi });
  }
  return out;
}

// ─── All-time movie rating: votes against the film's own era ──────────────────
// The weighted rating above measures votes against the pool. That fits one
// year or one decade; in the all-time movie pool it fails both ways. A bar
// low enough to keep the classics - TMDB's audience gives a film of the 1950s
// a fraction of a recent film's votes - leaves the bare average for everyone,
// and a release of this year, rated by its first enthusiastic viewers, stands
// above films whose rating settled long ago. A bar high enough to hold that
// release back drops the classics.
//
// So a film's votes are measured against what a well-known film of its own
// release year has:
//
//   level(year) - the votes of the ERA_LEVEL_RANK-th most-voted film of that
//                 year in the catalogue, the median over the years within
//                 ERA_SMOOTHING_YEARS, never lower than an earlier year's
//   r     = votes / level(year), counted up to ERA_VOTE_RATIO_CAP
//   score = C + r / (r + ERA_HALF_WEIGHT_RATIO) · (R - C)
//
//   R - the film's average rating, C - the pool's mean rating.
//
// The level never falls with the years because the films of the latest years
// are still gathering votes: against a level of their own they would all
// look settled. Past the cap more votes give no edge, as in the weighted
// rating.
//
// A year with too few films in it and around it for a level of its own takes
// the level reached before it. Only a year before the first level has none,
// and a film of such a year counts as settled.
//
// Ties: more votes first, then the pool's order (the sort is stable). A
// title without numbers counts as the pool's mean.
const ERA_LEVEL_RANK        = 20;
const ERA_SMOOTHING_YEARS   = 2;
const ERA_VOTE_RATIO_CAP    = 4;
// The ratio at which a film's own rating and the pool's mean weigh the same.
const ERA_HALF_WEIGHT_RATIO = 1;

export interface EraRatedEntry extends RatedEntry {
  year: number | null;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function releaseYearOf(releaseDate: string | null): number | null {
  return releaseDate != null && /^\d{4}/.test(releaseDate) ? Number(releaseDate.slice(0, 4)) : null;
}

// The vote level of every release year that has one: every year with a voted
// film, from the first year that has a level on.
export function buildEraVoteLevels(
  films: readonly { year: number | null; votes: number | null }[],
): Map<number, number> {
  const votesByYear = new Map<number, number[]>();
  for (const film of films) {
    if (film.year == null || film.votes == null || film.votes <= 0) continue;
    const votes = votesByYear.get(film.year);
    if (votes) votes.push(film.votes);
    else votesByYear.set(film.year, [film.votes]);
  }

  const ownLevels = new Map<number, number>();
  for (const [year, votes] of votesByYear) {
    if (votes.length < ERA_LEVEL_RANK) continue;
    votes.sort((a, b) => b - a);
    ownLevels.set(year, votes[ERA_LEVEL_RANK - 1]);
  }

  const levels = new Map<number, number>();
  let highest = 0;
  for (const year of [...votesByYear.keys()].sort((a, b) => a - b)) {
    const nearby: number[] = [];
    for (let y = year - ERA_SMOOTHING_YEARS; y <= year + ERA_SMOOTHING_YEARS; y++) {
      const level = ownLevels.get(y);
      if (level != null) nearby.push(level);
    }
    if (nearby.length > 0) highest = Math.max(highest, median(nearby));
    if (highest > 0) levels.set(year, highest);
  }
  return levels;
}

export function rankByEraRelativeRating<T extends EraRatedEntry>(
  pool:   readonly T[],
  levels: ReadonlyMap<number, number>,
): T[] {
  const known = pool.filter(
    (p): p is T & { rating: number; votes: number } => p.rating != null && p.votes != null && p.votes > 0,
  );
  if (known.length === 0) return pool.slice();
  const c = known.reduce((sum, p) => sum + p.rating, 0) / known.length;
  return pool
    .map((p) => {
      const v = p.votes ?? 0;
      const level = p.year == null ? undefined : levels.get(p.year);
      const settled = v > 0 ? ERA_VOTE_RATIO_CAP : 0;
      const r = level == null ? settled : Math.min(v / level, ERA_VOTE_RATIO_CAP);
      const weight = r / (r + ERA_HALF_WEIGHT_RATIO);
      return { p, v, score: c + weight * ((p.rating ?? c) - c) };
    })
    .sort((a, b) => b.score - a.score || b.v - a.v)
    .map((x) => x.p);
}

// ─── All-time ranking (derived from MediaItem) ────────────────────────────────
// No snapshot: SELECTs on MediaItem, fine at the current catalog size. Rank
// is the position in the sort, so every ordering needs a deterministic
// tiebreaker, or equal titles would shuffle between requests.

// Vote-count floors for the all-time rating, against 10/10-from-few-votes
// noise. TV's pool is ~16× smaller (decades, not years), so it gets 1000.
// Movies: TMDB's audience is small and many classics (Casablanca, Vertigo)
// have only 5-10 thousand votes there, so a higher floor drops them; a lower
// one (3,000, 1,000) lets fandom-rated titles into the top 10.
const ALL_TIME_RATING_VOTE_FLOOR_MOVIE = 5000;
const ALL_TIME_RATING_VOTE_FLOOR_TV    = 1000;

// The levels need every voted film of the catalogue, not the pool above the
// floor: the 20th most-voted film of an old year has a few hundred votes.
async function readMovieEraVoteLevels(): Promise<Map<number, number>> {
  const films = await prisma.mediaItem.findMany({
    where:  {
      mediaType:     'movie',
      tmdbVoteCount: { gt: 0 },
      tmdbDeletedAt: null,
    },
    select: { releaseDate: true, tmdbVoteCount: true },
  });
  return buildEraVoteLevels(
    films.map((f) => ({ year: releaseYearOf(f.releaseDate), votes: f.tmdbVoteCount })),
  );
}

const ALL_TIME_MEDIA_SELECT = {
  tmdbId:        true,
  title:         true,
  releaseDate:   true,
  posterPath:    true,
  backdropPath:  true,
  tmdbRating:    true,
  tmdbVoteCount: true,
  overview:      true,
  revenue:       true,
} as const;

/**
 * The all-time top for a sort, read directly from MediaItem; rank is the
 * position in a deterministic order (1..N).
 *
 *   - rating:  the whole pool above the vote floor (about a thousand rows);
 *              movies by `rankByEraRelativeRating`, series by
 *              `rankByWeightedRating`; ties by voteCount desc, then tmdbId asc
 *   - revenue: movies with non-null revenue, by revenue desc, then tmdbId asc
 *
 * Returns an empty array (never null) when nothing matches.
 */
export async function getTopMoviesAllTime(args: {
  mediaType: MediaTypeKey;
  sort:      RankingSort;
  limit?:    number;
}): Promise<RankingSnapshotEntry[]> {
  const { mediaType, sort } = args;
  const limit = args.limit ?? 100;
  assertSortCompatibleWithMediaType(mediaType, sort);

  const ratingFloor =
    mediaType === 'movie'
      ? ALL_TIME_RATING_VOTE_FLOOR_MOVIE
      : ALL_TIME_RATING_VOTE_FLOOR_TV;

  const rankPool = async () => {
    // The whole pool above the floor - the weights need all of it. Read in
    // (votes desc, tmdbId asc) order: the stable sort leaves equal scores
    // with equal votes in tmdbId order.
    const pool = (await prisma.mediaItem.findMany({
      where:  {
        mediaType,
        tmdbVoteCount: { gte: ratingFloor },
        tmdbDeletedAt: null,    // discovery filter — hide soft-deleted
      },
      orderBy: [
        { tmdbVoteCount: 'desc' },
        { tmdbId:        'asc'  },
      ],
      select: ALL_TIME_MEDIA_SELECT,
    })).map((m) => ({
      m,
      rating: m.tmdbRating,
      votes:  m.tmdbVoteCount,
      year:   releaseYearOf(m.releaseDate),
    }));
    if (mediaType !== 'movie') return rankByWeightedRating(pool);
    return pool.length === 0 ? pool : rankByEraRelativeRating(pool, await readMovieEraVoteLevels());
  };

  const mediaItems =
    sort === 'rating'
      ? (await rankPool()).slice(0, limit).map((x) => x.m)
      : await prisma.mediaItem.findMany({
          where:  {
            mediaType,             // narrowed to 'movie' by the assert above
            revenue:       { not: null },
            tmdbDeletedAt: null,   // discovery filter — hide soft-deleted
          },
          orderBy: [
            { revenue: 'desc' },
            { tmdbId:  'asc'  },
          ],
          take:   limit,
          select: ALL_TIME_MEDIA_SELECT,
        });

  return mediaItems.map((m, idx) => ({
    tmdbId:    m.tmdbId,
    rank:      idx + 1,
    mediaItem: m,
  }));
}

// ─── Shared mapper: RankingSnapshotEntry → TopMovieItem ──────────────────────
// The ranking response item for the per-year and all-time endpoints. The
// per-year TMDB fallback in top-by-year maps on its own: raw TMDB results
// have no MediaItem.

export interface TopMovieItem {
  tmdbId:      number;
  mediaType:   MediaTypeKey;       // 'movie' | 'tv'
  title:       string;
  year:        string | null;
  posterPath:  string | null;
  // The Top 10 mosaic shows a frame on its wide tiles (#1, #3, #4).
  backdropPath: string | null;
  voteAverage: number | null;
  voteCount:   number | null;
  ratingRank:  number | null;
  revenueRank: number | null;
  revenue:     number | null;
  overview:    string | null;
  inWatchList: boolean;
  inWishList:  boolean;
  inLibrary:   boolean;
  userMediaId: string | null;
}

export function toTopMovieItem(
  entry:         RankingSnapshotEntry,
  mediaType:     MediaTypeKey,
  sort:          RankingSort,
  libraryStatus: Map<number, LibraryStatus>,
): TopMovieItem {
  const m = entry.mediaItem;
  const status = libraryStatus.get(entry.tmdbId);
  const yearStr =
    m.releaseDate && m.releaseDate.length >= 4
      ? m.releaseDate.substring(0, 4)
      : null;

  return {
    tmdbId:      entry.tmdbId,
    mediaType,
    title:       m.title,
    year:        yearStr,
    posterPath:  m.posterPath,
    backdropPath: m.backdropPath,
    voteAverage: m.tmdbRating,
    voteCount:   m.tmdbVoteCount,
    ratingRank:  sort === 'rating'  ? entry.rank : null,
    revenueRank: sort === 'revenue' ? entry.rank : null,
    // BigInt → Number for JSON. Real-world max gross (~$3B) is well below
    // Number.MAX_SAFE_INTEGER (9.007e15) — no precision risk. TV always has
    // null revenue (TV is rating-only); the ternary handles it.
    revenue:     sort === 'revenue' && m.revenue != null ? Number(m.revenue) : null,
    overview:    m.overview,
    inWatchList: status?.inWatchList ?? false,
    inWishList:  status?.inWishList  ?? false,
    inLibrary:   status != null,
    userMediaId: status?.userMediaId ?? null,
  };
}
