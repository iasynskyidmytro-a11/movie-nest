// Offline ranking-snapshot builder and the only writer of TopMovieRanking, the
// loader of the titles that the tops need, and the reads of every top. The builder
// and the loader run from maintenance scripts, never from request handlers.
//
// Pipeline per (year, sort):
//   1. fetch up to 5 TMDB discover pages (100 candidates): revenue in TMDB's
//      order, rating by `byRating` above the vote floor of the period
//   2. ensure each candidate's MediaItem exists / is up to date, until the top is
//      full. A list of TMDB names candidates and no more: what the top asks for is
//      checked for each of them, a member of the previous snapshot or not, before
//      its title is stored and before the top is
//   3. in one transaction: the fresh rating and votes of the members of a
//      rating top, DELETE + INSERT into TopMovieRanking
// A page or a title that could not be read stops it before 3: a top without them
// would look complete, and the previous one is better than that.
//
// Idempotent; the transaction rules out torn writes, and unique constraints
// on (year, sort, rank) and (year, sort, tmdbId, mediaType) catch logic bugs.

import { Prisma } from '@prisma/client';
import { AdultTitleError, isMarkedAdult, VISIBLE_TITLE } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { isDecade } from '@/lib/decade';
import {
  ALL_TIME_TOP_SIZE,
  DEFAULT_YEAR_MIN_TITLES,
  FIRST_MOVIE_YEAR,
  isSortOf,
  PERIOD_TOP_SIZE,
  SORTS_OF,
  STORED_TOP_SIZE,
  type RankingSort,
  type StoredSort,
} from '@/lib/ranking-rules';
import { discoverMoviesByYear, discoverTitles, discoverTVByDecade, getMovieDetails, TmdbHttpError } from '@/lib/tmdb';
import { assertAnswerIsFor, hasVotes, readList, UnreadableTmdbAnswerError } from '@/lib/tmdb-answer';
import {
  getOrCreateMediaItem,
  enrichExistingMediaItem,
  refreshMediaItem,
  storeListedRating,
  type LibraryStatus,
  type MediaTypeKey,
} from '@/lib/media-item-service';
import type { TmdbList, TmdbListItem, TmdbMovieDetails } from '@/types/tmdb';

// Checked at every public entry point, so a bad combination throws instead of
// returning a confusing empty result.
function assertSortCompatibleWithMediaType(
  mediaType: MediaTypeKey,
  sort:      RankingSort,
): void {
  if (!isSortOf(mediaType, sort)) {
    throw new Error(
      `Invalid (mediaType, sort) - got ${mediaType}/${sort}, only ${SORTS_OF[mediaType].join(', ')} are supported`,
    );
  }
}

const PAGE_SIZE = 20;
const MAX_PAGES = 5;   // 100 candidates

// ─── The order of a rating top ────────────────────────────────────────────────
// TMDB's rating as it stands, then the votes, then the id. No weighting: the
// place has to follow from the number that is shown beside it, and the vote
// floors below are the only condition of entry.
//
// The rating is compared in full, not rounded to the tenth on the screen.
//
// A snapshot decides which titles are in a top of a year or a decade: the vote
// floor is checked when it is built and not again. Their order comes from the
// numbers in the catalogue at every read, because a refresh of the catalogue
// changes those numbers after the snapshot was built.

const RATING_ORDER = [
  // PostgreSQL puts NULL first in a descending order.
  { tmdbRating:    { sort: 'desc', nulls: 'last' } },
  { tmdbVoteCount: { sort: 'desc', nulls: 'last' } },
  { tmdbId: 'asc' },
] satisfies Prisma.MediaItemOrderByWithRelationInput[];

interface Candidate {
  tmdbId: number;
  /** What TMDB's list says now. */
  rating: number;
  votes:  number;
  /** The release or the first air date, '' without one. */
  date:   string;
}

function byRating(a: Candidate, b: Candidate): number {
  return b.rating - a.rating || b.votes - a.votes || a.tmdbId - b.tmdbId;
}

// ─── Vote floors ──────────────────────────────────────────────────────────────
// TMDB's audience gives a film of the 1950s a fraction of a recent film's votes.
// So a year asks for a share of what its own well-known films have, its level;
// one number for every year leaves the old years empty or lets a film with a
// hundred enthusiastic votes lead a recent one.

const YEAR_FLOOR_MIN_VOTES  = 100;
// A tenth. Divided, not multiplied by 0.1: the rounding of that product can
// push a whole number up by one vote.
const YEAR_FLOOR_LEVEL_PART = 10;

// Series have no levels: a decade holds too few of them. Those of the earlier
// decades have far fewer votes.
const FIRST_DECADE_OF_HIGH_FLOOR = 1990;
const DECADE_FLOOR_EARLY         = 200;
const DECADE_FLOOR_LATE          = 1000;

// All-time movies: many classics have only 5-10 thousand votes on TMDB, a
// higher floor drops them. Series have far fewer votes altogether.
const ALL_TIME_VOTE_FLOOR = { movie: 5000, tv: 1000 } as const satisfies Record<MediaTypeKey, number>;

// The level of a release year: the votes of the ERA_LEVEL_RANK-th most-voted
// film of that year in the catalogue, the median over the years within
// ERA_SMOOTHING_YEARS, never lower than an earlier year's.
//
// It never falls with the years because the films of the latest years are still
// gathering votes: against a level of their own almost any of them would pass.
//
// A year with too few films in it and around it for a level of its own takes
// the level reached before it. Only a year before the first level has none.
const ERA_LEVEL_RANK      = 20;
const ERA_SMOOTHING_YEARS = 2;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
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

// The films that buildEraVoteLevels needs, and no others: all films with a vote
// are most of the catalogue.
async function readMovieEraVoteLevels(): Promise<Map<number, number>> {
  return buildEraVoteLevels(await prisma.$queryRaw<{ year: number; votes: number }[]>`
    SELECT year, votes
    FROM (
      SELECT year, votes, ROW_NUMBER() OVER (PARTITION BY year ORDER BY votes DESC) AS place
      FROM (
        SELECT substring("releaseDate" from '^[0-9]{4}')::int AS year, "tmdbVoteCount" AS votes
        FROM "MediaItem"
        WHERE "mediaType" = 'movie' AND "tmdbVoteCount" > 0 AND "tmdbDeletedAt" IS NULL AND NOT adult
      ) film
      WHERE year IS NOT NULL
    ) placed
    WHERE place <= ${ERA_LEVEL_RANK}
  `);
}

function decadeVoteFloor(decade: number): number {
  return decade < FIRST_DECADE_OF_HIGH_FLOOR ? DECADE_FLOOR_EARLY : DECADE_FLOOR_LATE;
}

function yearVoteFloor(year: number, levels: ReadonlyMap<number, number>): number {
  // The levels come in the order of the years and never fall. A new year has no
  // voted film in the catalogue yet and takes the level of the last one.
  let level = 0;
  for (const [levelYear, yearLevel] of levels) {
    if (levelYear <= year) level = yearLevel;
  }
  return Math.max(YEAR_FLOOR_MIN_VOTES, Math.ceil(level / YEAR_FLOOR_LEVEL_PART));
}

/**
 * The places of every top of a year or a decade, for the people leaderboard.
 * Columns: year, sort, "mediaType", "tmdbId", rank.
 *
 *   - rating:  as they are shown, by RATING_ORDER in SQL. A title that is hidden or
 *     gone from TMDB has no place
 *   - revenue: as they are stored. The page numbers the films it shows, so a
 *     film below one that is hidden or gone from TMDB stands higher there
 */
export const TOP_PLACES = Prisma.sql`
  SELECT t.year, t.sort, t."mediaType", t."tmdbId", t.rank
  FROM "TopMovieRanking" t
  WHERE t.sort <> 'rating'
  UNION ALL
  SELECT t.year, t.sort, t."mediaType", t."tmdbId",
         (ROW_NUMBER() OVER (
           PARTITION BY t.year, t."mediaType"
           ORDER BY i."tmdbRating" DESC NULLS LAST, i."tmdbVoteCount" DESC NULLS LAST, i."tmdbId"
         ))::int AS rank
  FROM "TopMovieRanking" t
  JOIN "MediaItem" i ON i."tmdbId" = t."tmdbId" AND i."mediaType" = t."mediaType"
  WHERE t.sort = 'rating' AND NOT i.adult AND i."tmdbDeletedAt" IS NULL
`;

// ─── candidate collection ─────────────────────────────────────────────────────

function isReadableTitle(entry: TmdbListItem | null | undefined): entry is TmdbListItem & { id: number } {
  return Number.isInteger(entry?.id);
}

function isReadableRating(entry: TmdbListItem | null | undefined): entry is TmdbListItem & { id: number } {
  return entry != null && isReadableTitle(entry) && (isMarkedAdult(entry) || hasVotes(entry));
}

// A list of TMDB, page by page, without its adult titles. Every page is whole or an
// error: a page that failed, an entry that cannot be read or a page that is empty
// before the last one would otherwise pass for a shorter list. lib/tmdb.ts has
// already retried a failed page, and another round here would multiply its time
// limit.
//
// The end is the page that TMDB calls the last one, not the first short page: a
// short one may have more behind it.
async function* readDiscoverPages(
  what:       string,
  isReadable: typeof isReadableTitle,
  fetchPage:  (page: number) => Promise<TmdbList<TmdbListItem>>,
): AsyncGenerator<Candidate[]> {
  // By id: TMDB occasionally returns the same title on adjacent pages, and the
  // unique constraint on (year, sort, tmdbId, mediaType) would reject the whole
  // createMany batch.
  const seen = new Set<number>();
  for (let page = 1; ; page++) {
    const answer   = await fetchPage(page);
    const results  = readList(`page ${page} of ${what}`, answer?.results, isReadable);
    const lastPage = answer.total_pages;
    // A list without a title has one page, which is empty.
    if (typeof lastPage !== 'number' || (results.length === 0 && lastPage >= Math.max(page, 2))) {
      throw new UnreadableTmdbAnswerError(`TMDb answer is incomplete: page ${page} of ${what}`);
    }
    const found: Candidate[] = [];
    for (const r of results) {
      if (isMarkedAdult(r) || seen.has(r.id)) continue;
      seen.add(r.id);
      found.push({ tmdbId: r.id, rating: r.vote_average ?? 0, votes: r.vote_count ?? 0, date: r.release_date ?? r.first_air_date ?? '' });
    }
    yield found;
    if (page >= lastPage) return;
  }
}

async function readCandidates(...args: Parameters<typeof readDiscoverPages>): Promise<Candidate[]> {
  const found: Candidate[] = [];
  let pages = 0;
  for await (const page of readDiscoverPages(...args)) {
    found.push(...page);
    if (++pages === MAX_PAGES) break;
  }
  return found;
}

// `year` is the release year for movies; for tv it is the decade start
// (1980 → "1980s"), expanded to a first_air_date range in discoverTVByDecade.
async function collectCandidates(
  year:      number,
  mediaType: MediaTypeKey,
  sort:      StoredSort,
): Promise<Candidate[]> {
  const what = `${mediaType}/${year} by ${sort}`;
  if (sort === 'revenue') {
    return readCandidates(what, isReadableTitle, (page) => discoverMoviesByYear({ year, sort, page }));
  }
  const voteFloor = mediaType === 'tv' ? decadeVoteFloor(year) : yearVoteFloor(year, await readMovieEraVoteLevels());
  const listed = await readCandidates(what, isReadableRating, (page) =>
    mediaType === 'tv'
      ? discoverTVByDecade({ decade: year, page, voteCountGte: voteFloor })
      : discoverMoviesByYear({ year, sort, page, voteCountGte: voteFloor }),
  );
  const period = mediaType === 'tv' ? String(year).slice(0, 3) : `${year}-`;
  // The list was asked for with the vote floor, so an empty one can be true, and the top
  // is empty then. It is not believed while the catalogue knows a title for this top.
  if (listed.length === 0 && await prisma.mediaItem.count({
    where: { mediaType, tmdbDeletedAt: null, ...VISIBLE_TITLE, tmdbVoteCount: { gte: voteFloor }, releaseDate: { startsWith: period } },
  }) > 0) {
    throw new UnreadableTmdbAnswerError(`TMDb lists no title for ${what}, but the catalogue holds some - the previous snapshot stays`);
  }
  return listed.filter((c) => c.votes >= voteFloor && c.date.startsWith(period)).sort(byRating);
}

// ─── What Top Grossing asks for ───────────────────────────────────────────────
// A released film with a revenue, of the year or of all time. TMDB fills the list of a
// year that has few of them with films without one. With no vote floor, the release date
// is what keeps out invented records. Asked of TMDB's details before a film is stored;
// of the catalogue before the top of a year is, and at every read of the all-time one.

type GrossingPeriod = number | 'all time';

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function isGrossingFilm(period: GrossingPeriod, { id, revenue, release_date }: TmdbMovieDetails): boolean {
  // TMDB sends 0 and '' for none. A field that is missing says nothing of the film.
  if (revenue === undefined || release_date === undefined) {
    throw new UnreadableTmdbAnswerError(`TMDb answer for movie ${id} does not tell the revenue or the release date`);
  }
  if (!revenue || revenue < 0 || !release_date || release_date > utcToday()) return false;
  return period === 'all time' || release_date.startsWith(`${period}-`);
}

const grossingFilms = (year: number) => ({
  revenue:     { gt: 0 },
  releaseDate: { startsWith: `${year}-`, lte: utcToday() },
}) satisfies Prisma.MediaItemWhereInput;

// ─── MediaItem ensure pass ────────────────────────────────────────────────────
// There is no foreign key (TopMovieRanking is a soft reference), but the read
// path joins on (tmdbId, mediaType), so a missing MediaItem would show as a
// hole. enrichExistingMediaItem fills empty fields and overwrites no populated
// one except the mark `adult`.
//
// `grossingIn`: the period whose Top Grossing the film is for. Then a film that is not
// one for it is not stored, and one that the catalogue holds is refreshed: a revenue
// that TMDB has taken back would keep its place otherwise.
//   - 'unavailable': TMDB has answered and there is no such title for us, because
//     it is marked as adult, no longer exists (404) or is not for that top. No
//     failure: asking again gives the same;
//   - 'failed': not known.
async function ensureCatalogRow(
  tmdbId:      number,
  mediaType:   MediaTypeKey,
  grossingIn?: GrossingPeriod,
): Promise<'ok' | 'unavailable' | 'failed'> {
  try {
    const existing = await prisma.mediaItem.findUnique({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
      select: { tmdbSyncedAt: true },
    });
    if (existing && grossingIn != null) {
      if (!isSyncedToday(existing)) await refreshMediaItem(tmdbId, mediaType);
    } else if (existing) {
      await enrichExistingMediaItem(tmdbId, mediaType);
    } else {
      if (grossingIn != null) {
        const details = await getMovieDetails(tmdbId);
        assertAnswerIsFor(mediaType, tmdbId, details);
        if (!isGrossingFilm(grossingIn, details)) return 'unavailable';
      }
      await getOrCreateMediaItem(tmdbId, mediaType);
    }
    return 'ok';
  } catch (err) {
    if (err instanceof AdultTitleError || (err instanceof TmdbHttpError && err.status === 404)) return 'unavailable';
    logError(`[ranking-service] catalog ensure failed for ${mediaType}/${tmdbId}`, err, '[ranking-service] catalog ensure failed');
    return 'failed';
  }
}

// ─── public API ───────────────────────────────────────────────────────────────

export interface BuildYearSnapshotResult {
  year:       number;
  mediaType:  MediaTypeKey;
  sort:       StoredSort;
  candidates: number;
  inserted:   number;
  skipped:    boolean; // true when TMDB listed nothing by revenue and nothing was written
}

/** Throws for a period that has no rating top, so that no run brings back one that no page shows. */
function assertHasRatingTop(year: number, mediaType: MediaTypeKey): void {
  if (mediaType === 'tv' ? isDecade(year) : year >= FIRST_MOVIE_YEAR.rating) return;
  throw new Error(`There is no rating top of ${mediaType}/${year}`);
}

/**
 * Rebuild the TopMovieRanking snapshot for one (year, mediaType, sort).
 * `year` is a release year for movies and a decade start for tv (1980 ↦
 * "1980s").
 *
 *   - a page or a title that could not be read → throws, no ranking rows written
 *     (the existing snapshot stays)
 *   - by revenue, empty TMDB response → the same without an error
 *   - by rating, empty TMDB response → an empty top, or an error when the catalogue
 *     holds a title for it
 *   - a title that does not meet what the top asks for (any more) → has no place;
 *     its MediaItem stays
 *   - fewer titles than the top has places, or none → inserts what was found
 *   - duplicate tmdbIds in TMDB response → deduplicated before insert
 *   - existing snapshot for (year, mediaType, sort) → atomically replaced
 */
export async function buildYearSnapshot(args: {
  year:      number;
  mediaType: MediaTypeKey;
  sort:      StoredSort;
}): Promise<BuildYearSnapshotResult> {
  const { year, mediaType, sort } = args;
  assertSortCompatibleWithMediaType(mediaType, sort);
  if (sort === 'rating') assertHasRatingTop(year, mediaType);

  const candidates = await collectCandidates(year, mediaType, sort);

  const size = STORED_TOP_SIZE[sort];
  const members: Candidate[] = [];
  // A candidate that cannot be shown gives its place to the next one.
  for (let next = 0; next < candidates.length && members.length < size;) {
    const batch = candidates.slice(next, next + Math.min(PAGE_SIZE, size - members.length));
    next += batch.length;

    // Sequential, to keep the TMDB call rate predictable.
    const usable: Candidate[] = [];
    let failed = 0;
    for (const candidate of batch) {
      const outcome = await ensureCatalogRow(candidate.tmdbId, mediaType, sort === 'revenue' ? year : undefined);
      if (outcome === 'ok') usable.push(candidate);
      else if (outcome === 'failed') failed++;
    }
    if (failed > 0) {
      throw new Error(`${failed} of the titles of ${mediaType}/${year} by ${sort} could not be loaded - the previous snapshot stays`);
    }

    // Titles that are hidden or gone stay out: they are filtered when the
    // snapshot is read. Read after the pass above, which may have changed the
    // mark. One query for the batch; the order is kept.
    const shown = await prisma.mediaItem.findMany({
      where:  {
        tmdbId: { in: usable.map((c) => c.tmdbId) },
        mediaType,
        tmdbDeletedAt: null,
        ...VISIBLE_TITLE,
        ...(sort === 'revenue' && grossingFilms(year)),
      },
      select: { tmdbId: true },
    });
    const shownIds = new Set(shown.map((m) => m.tmdbId));
    members.push(...usable.filter((c) => shownIds.has(c.tmdbId)));
    // The list goes by revenue: behind a whole batch without one there is none.
    if (sort === 'revenue' && shownIds.size === 0) break;
  }

  // The list by revenue is asked for without a vote floor and always names films of a
  // year: an empty one is an outage and does not wipe a snapshot. A list of titles that
  // are all not for this top is an answer, and the top is empty then.
  if (sort === 'revenue' && candidates.length === 0) {
    return { year, mediaType, sort, candidates: candidates.length, inserted: 0, skipped: true };
  }

  const rows = members.map(({ tmdbId }, idx) => ({
    year,
    sort,
    rank: idx + 1,
    tmdbId,
    mediaType,
  }));

  // Atomic replace: either the new snapshot is fully visible or the old one
  // stays. `mediaType` in deleteMany matters: 1990 is both a movie year and a
  // tv decade start, and one rebuild must not wipe the other's snapshot.
  // The members of a rating top get the numbers they were chosen and ordered by:
  // the top is shown in the order of the catalogue's numbers.
  await prisma.$transaction([
    ...(sort === 'rating' ? members.map((m) => storeListedRating(m.tmdbId, mediaType, m)) : []),
    prisma.topMovieRanking.deleteMany({ where: { year, sort, mediaType } }),
    prisma.topMovieRanking.createMany({ data: rows }),
  ]);

  return {
    year,
    mediaType,
    sort,
    candidates: candidates.length,
    inserted: rows.length,
    skipped: false,
  };
}

// ─── Read-side helper ─────────────────────────────────────────────────────────
// DB-only, never calls TMDB; on a snapshot miss the caller decides what to
// answer. Selects only the MediaItem fields the /top-by-year UI uses, to
// keep the contract and the payload of up to 100 rows small.

const RANKING_MEDIA_SELECT = {
  tmdbId:        true,
  title:         true,
  releaseDate:   true,
  posterPath:    true,
  backdropPath:  true,
  tmdbRating:    true,
  tmdbVoteCount: true,
  overview:      true,
  budget:        true,
  revenue:       true,
} as const;

export interface RankingMediaItem {
  tmdbId:        number;
  title:         string;
  releaseDate:   string | null;
  posterPath:    string | null;
  backdropPath:  string | null;
  tmdbRating:    number | null;
  tmdbVoteCount: number | null;
  overview:      string | null;
  budget:        bigint | null;
  revenue:       bigint | null;
}

export interface RankingSnapshotEntry {
  tmdbId:    number;
  rank:      number;
  mediaItem: RankingMediaItem;
}

// The place of a title is its position in the list.
function numbered(mediaItems: readonly RankingMediaItem[]): RankingSnapshotEntry[] {
  return mediaItems.map((m, idx) => ({ tmdbId: m.tmdbId, rank: idx + 1, mediaItem: m }));
}

// ─── The tops without a snapshot ──────────────────────────────────────────────
// Who is in them and in what order follows from the numbers of the catalogue at
// every read, so they need no rebuild. What they do need is that the catalogue holds
// the titles: `loadRankingTitles`.
//
// A film without a budget or a revenue on TMDB has no place by profit and by ROI.

type CatalogSort = Exclude<RankingSort, StoredSort>;

const CATALOG_TOPS: Record<CatalogSort, { eligible: Prisma.Sql; order: Prisma.Sql }> = {
  votes: {
    eligible: Prisma.sql`TRUE`,
    order:    Prisma.sql`"tmdbVoteCount" DESC, "tmdbRating" DESC NULLS LAST`,
  },
  profit: {
    eligible: Prisma.sql`budget >= 100000 AND revenue > budget`,
    order:    Prisma.sql`revenue - budget DESC`,
  },
  // A ratio multiplies an error of the budget, and the smallest budgets on TMDB are
  // often in a wrong unit.
  roi: {
    eligible: Prisma.sql`budget >= 10000 AND revenue > budget`,
    order:    Prisma.sql`(revenue - budget)::numeric / budget DESC`,
  },
};

function isCatalogSort(sort: RankingSort): sort is CatalogSort {
  return sort in CATALOG_TOPS;
}

// Keeps out the titles that hardly anybody has seen, among them records with an
// invented revenue.
const CATALOG_MIN_VOTES      = 100;
const ROI_ALL_TIME_MIN_VOTES = 1000;

/**
 * `year`: as in TopMovieRanking - a release year or the start of a decade -, or null
 * for all time. `among`: of these titles alone.
 */
async function readCatalogTop({ mediaType, sort, year, limit, among }: {
  mediaType: MediaTypeKey;
  sort:      CatalogSort;
  year:      number | null;
  limit:     number;
  among?:    number[];
}): Promise<RankingSnapshotEntry[]> {
  const voteFloor = sort !== 'roi' ? CATALOG_MIN_VOTES
    : year == null ? ROI_ALL_TIME_MIN_VOTES
    : yearVoteFloor(year, await readMovieEraVoteLevels());
  const period = year == null ? Prisma.empty : Prisma.sql`
      AND substring("releaseDate" from '^[0-9]{4}')::int BETWEEN ${year} AND ${mediaType === 'tv' ? year + 9 : year}`;
  const ofThese = among ? Prisma.sql`AND "tmdbId" = ANY(${among})` : Prisma.empty;
  const { eligible, order } = CATALOG_TOPS[sort];

  return numbered(await prisma.$queryRaw<RankingMediaItem[]>`
    SELECT ${Prisma.raw(Object.keys(RANKING_MEDIA_SELECT).map((column) => `"${column}"`).join(', '))}
    FROM "MediaItem"
    WHERE "mediaType" = ${mediaType} AND NOT adult AND "tmdbDeletedAt" IS NULL
      AND "tmdbVoteCount" >= ${voteFloor} AND ${eligible} ${period} ${ofThese}
    ORDER BY ${order}, "tmdbId"
    LIMIT ${limit}
  `);
}

/**
 * The top of one year (movies) or decade (series) with its MediaItems.
 *
 *   - rating:  in RATING_ORDER, numbered 1..N
 *   - revenue: in the stored order, with the stored places
 *   - the others: from the catalogue (`readCatalogTop`), never null
 *
 * Returns `null` when no snapshot exists, otherwise up to `limit` entries. A row
 * whose MediaItem is missing, hidden or gone from TMDB is dropped; in a revenue
 * top its place stays empty. No N+1.
 */
export async function getTopMoviesByYear(args: {
  year:      number;
  mediaType: MediaTypeKey;
  sort:      RankingSort;
  limit:     number;
}): Promise<RankingSnapshotEntry[] | null> {
  const { year, mediaType, sort, limit } = args;
  assertSortCompatibleWithMediaType(mediaType, sort);
  if (isCatalogSort(sort)) return readCatalogTop({ mediaType, sort, year, limit });

  const rankingRows = await prisma.topMovieRanking.findMany({
    where:   { year, sort, mediaType },
    orderBy: { rank: 'asc' },
    // The stored order says nothing about who leads a rating top now.
    ...(sort === 'revenue' && { take: limit }),
    select:  { tmdbId: true, rank: true },
  });

  if (rankingRows.length === 0) return null;

  const where = {
    tmdbId: { in: rankingRows.map((r) => r.tmdbId) },
    mediaType,
    // Discovery filter - titles gone from TMDB and those marked as adult, also
    // after the snapshot was built, drop out of public rankings.
    tmdbDeletedAt: null,
    ...VISIBLE_TITLE,
  };

  if (sort === 'rating') {
    return numbered(await prisma.mediaItem.findMany({
      where,
      orderBy: RATING_ORDER,
      take:    limit,
      select:  RANKING_MEDIA_SELECT,
    }));
  }

  const mediaItems = await prisma.mediaItem.findMany({ where, select: RANKING_MEDIA_SELECT });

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

/**
 * The top of movies that the Top page opens while no year is chosen: that of the
 * latest year, up to the current one, which shows DEFAULT_YEAR_MIN_TITLES titles. A
 * year that has just begun has none or almost none. The current year when there is
 * no such top.
 */
export async function getLatestFilledTop(
  { sort, limit }: { sort: RankingSort; limit: number },
): Promise<{ year: number; entries: RankingSnapshotEntry[] | null }> {
  const currentYear = new Date().getFullYear();

  if (isCatalogSort(sort)) {
    for (let year = currentYear; year >= FIRST_MOVIE_YEAR[sort]; year--) {
      const entries = await readCatalogTop({ mediaType: 'movie', sort, year, limit });
      if (entries.length >= DEFAULT_YEAR_MIN_TITLES) return { year, entries };
    }
    return { year: currentYear, entries: [] };
  }

  // The titles are counted as the page shows them, not the rows of the snapshot.
  const [latest] = await prisma.$queryRaw<{ year: number }[]>`
    SELECT t.year
    FROM "TopMovieRanking" t
    JOIN "MediaItem" i ON i."tmdbId" = t."tmdbId" AND i."mediaType" = t."mediaType"
    WHERE t."mediaType" = 'movie' AND t.sort = ${sort}
      AND t.year BETWEEN ${FIRST_MOVIE_YEAR[sort]} AND ${currentYear}
      AND NOT i.adult AND i."tmdbDeletedAt" IS NULL
    GROUP BY t.year
    HAVING COUNT(*) >= ${DEFAULT_YEAR_MIN_TITLES}
    ORDER BY t.year DESC
    LIMIT 1
  `;
  const year = latest?.year ?? currentYear;
  return { year, entries: await getTopMoviesByYear({ year, mediaType: 'movie', sort, limit }) };
}

// ─── All-time ranking (derived from MediaItem) ────────────────────────────────
// No snapshot: SELECTs on MediaItem, fine at the current catalog size. Rank
// is the position in the sort, so every ordering needs a deterministic
// tiebreaker, or equal titles would shuffle between requests.

/**
 * The all-time top for a sort, read directly from MediaItem; rank is the
 * position in a deterministic order (1..N).
 *
 *   - rating:  titles above the vote floor, in RATING_ORDER
 *   - revenue: released movies with non-null revenue, by revenue desc, then
 *     tmdbId asc. Without a vote floor, the release date is what keeps out
 *     invented records: some of them have none
 *   - the others: `readCatalogTop`
 *
 * Returns an empty array (never null) when nothing matches.
 */
export async function getTopMoviesAllTime(args: {
  mediaType: MediaTypeKey;
  sort:      RankingSort;
  limit?:    number;
}): Promise<RankingSnapshotEntry[]> {
  const { mediaType, sort } = args;
  const limit = args.limit ?? ALL_TIME_TOP_SIZE;
  assertSortCompatibleWithMediaType(mediaType, sort);
  if (isCatalogSort(sort)) return readCatalogTop({ mediaType, sort, year: null, limit });

  const visible = {
    mediaType,
    tmdbDeletedAt: null,    // discovery filter — hide soft-deleted
    ...VISIBLE_TITLE,
  };

  if (sort === 'rating') {
    return numbered(await prisma.mediaItem.findMany({
      where:   { ...visible, tmdbVoteCount: { gte: ALL_TIME_VOTE_FLOOR[mediaType] } },
      orderBy: RATING_ORDER,
      take:    limit,
      select:  RANKING_MEDIA_SELECT,
    }));
  }

  return numbered(await prisma.mediaItem.findMany({
    where:   { ...visible, revenue: { not: null }, releaseDate: { gt: '', lte: utcToday() } },
    orderBy: [
      { revenue: 'desc' },
      { tmdbId:  'asc'  },
    ],
    take:    limit,
    select:  RANKING_MEDIA_SELECT,
  }));
}

// ─── The titles that the tops need ────────────────────────────────────────────
// A top that is read from the catalogue - every all-time top, and those of
// CATALOG_TOPS - lacks a title that the catalogue does not hold. A snapshot brings
// its own members there and no others.

export interface LoadRankingTitlesResult {
  listed: number;
  added:  number;
  failed: number;
}

/**
 * Brings into the catalogue the titles that the tops of one period can show, and the
 * rating and the votes of those that are there up to date. `year`: a release year, the
 * start of a decade (series), or null for all time. Offline only.
 *
 *   - by votes: as many as the longest top has places and, where a top has a vote
 *     floor that the catalogue alone answers for, every title above it;
 *   - movies by revenue, for the tops by profit: a profit is never larger than the
 *     revenue, so the list is read until no film of a page earned more than the last
 *     place of the top has as its profit. The first 100 films by revenue are no proof
 *     of that. Of all time the list has no vote floor, as Top Grossing has none, so a
 *     film that is not one for that top is not stored; the top is whole by then, because
 *     each of the 100 films by profit earned more than its profit. Of a year its films
 *     come with the snapshot.
 *
 * A second run that adds nothing shows that every listed title has a row, not that it
 * stands in a top: a row that is marked as deleted, or has no release date or one of
 * another period, counts as held. The films of the list by revenue are refreshed, with
 * their budget and revenue; any other row is as its last refresh left it.
 *
 * A page that cannot be read throws; a title that fails is counted and the others are
 * stored. Both are made up for by another run.
 */
export async function loadRankingTitles({ mediaType, year }: {
  mediaType: MediaTypeKey;
  year:      number | null;
}): Promise<LoadRankingTitlesResult> {
  const result: LoadRankingTitlesResult = { listed: 0, added: 0, failed: 0 };
  const places = year == null ? ALL_TIME_TOP_SIZE : PERIOD_TOP_SIZE;
  const pages  = (by: 'votes' | 'revenue', voteCountGte: number) => readDiscoverPages(
    `${mediaType}/${year ?? 'all time'} by ${by}`,
    isReadableRating,
    (page) => discoverTitles({ mediaType, by, year, voteCountGte, page }),
  );

  const loadAbove = year == null ? Math.min(ALL_TIME_VOTE_FLOOR[mediaType], ROI_ALL_TIME_MIN_VOTES)
    : mediaType === 'movie' ? yearVoteFloor(year, await readMovieEraVoteLevels())
    : Infinity;
  for await (const titles of pages('votes', CATALOG_MIN_VOTES)) {
    for (const title of titles) await bringIntoCatalog(title, mediaType, result);
    const fewestVotes = Math.min(...titles.map((t) => t.votes));
    if (result.listed > places && fewestVotes < loadAbove) break;
  }
  if (mediaType === 'tv') return result;

  // The films of the list so far whose money is known as it is now. What the
  // catalogue holds of the others can be out of date and ends nothing.
  const known: number[] = [];
  for await (const titles of pages('revenue', year == null ? 0 : CATALOG_MIN_VOTES)) {
    const failedBefore = result.failed;
    const ofPage: number[] = [];
    for (const title of titles) {
      const outcome = await bringIntoCatalog(title, mediaType, result, year == null ? 'all time' : undefined);
      if (outcome === 'added' || (outcome === 'held' && await refreshMoney(title.tmdbId, result))) ofPage.push(title.tmdbId);
    }
    known.push(...ofPage);
    // Such a page does not say how much the films below it earned.
    if (ofPage.length === 0 || result.failed > failedBefore) continue;

    const last = (await readCatalogTop({ mediaType, sort: 'profit', year, limit: places, among: known })).at(places - 1)?.mediaItem;
    const above = await prisma.mediaItem.count({
      where: { tmdbId: { in: ofPage }, mediaType, revenue: { gt: last ? last.revenue! - last.budget! : 0 } },
    });
    if (above === 0) break;
  }
  return result;
}

async function bringIntoCatalog(
  title:       Candidate,
  mediaType:   MediaTypeKey,
  result:      LoadRankingTitlesResult,
  grossingIn?: GrossingPeriod,
): Promise<'held' | 'added' | 'unavailable' | 'failed'> {
  result.listed++;
  // An update that finds no row says that the title is not in the catalogue.
  if ((await storeListedRating(title.tmdbId, mediaType, title)).count > 0) return 'held';
  // A film of Top Grossing is checked by its details. Any other title is here for its votes.
  if (grossingIn == null && title.votes < CATALOG_MIN_VOTES) return 'unavailable';

  const outcome = await ensureCatalogRow(title.tmdbId, mediaType, grossingIn);
  if (outcome === 'failed') result.failed++;
  if (outcome !== 'ok') return outcome;
  await storeListedRating(title.tmdbId, mediaType, title);
  result.added++;
  return 'added';
}

/** Whether the film was read in full within a day, so that a repeated run does not ask for it again. */
function isSyncedToday({ tmdbSyncedAt }: { tmdbSyncedAt: Date | null }): boolean {
  return tmdbSyncedAt != null && Date.now() - tmdbSyncedAt.getTime() < 24 * 60 * 60 * 1000;
}

/** A list of TMDB carries no budget and no revenue. Returns whether those of the film are known now. */
async function refreshMoney(tmdbId: number, result: LoadRankingTitlesResult): Promise<boolean> {
  const row = await prisma.mediaItem.findUnique({
    where:  { tmdbId_mediaType: { tmdbId, mediaType: 'movie' } },
    select: { tmdbSyncedAt: true },
  });
  if (row && isSyncedToday(row)) return true;
  try {
    return await refreshMediaItem(tmdbId, 'movie') === 'updated';
  } catch (err) {
    logError(`[ranking-service] refresh failed for movie/${tmdbId}`, err, '[ranking-service] refresh failed');
    result.failed++;
    return false;
  }
}

// ─── Shared mapper: RankingSnapshotEntry → TopMovieItem ──────────────────────
// The ranking response item of the per-year, per-decade and all-time endpoints.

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
  budget:      number | null;       // in the tops by profit and by ROI
  revenue:     number | null;       // in these and in Top Grossing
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
  const byReturn = sort === 'profit' || sort === 'roi';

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
    // Number.MAX_SAFE_INTEGER (9.007e15) — no precision risk.
    budget:      byReturn && m.budget != null ? Number(m.budget) : null,
    revenue:     (byReturn || sort === 'revenue') && m.revenue != null ? Number(m.revenue) : null,
    overview:    m.overview,
    inWatchList: status?.inWatchList ?? false,
    inWishList:  status?.inWishList  ?? false,
    inLibrary:   status != null,
    userMediaId: status?.userMediaId ?? null,
  };
}
