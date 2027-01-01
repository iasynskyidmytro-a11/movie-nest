// DB-first search over the shared MediaItem catalog, behind /api/search: the
// local trigram index first, TMDB only when local hits are too few. The index
// (migration 20260509192903_local_search_index) is a GIN trigram index over
// `lower(unaccent(title || ' ' || originalTitle))`, so fuzzy and
// diacritic-insensitive matching comes with the lookup. Both sources share
// TMDB ids, so results are deduped by (mediaType, tmdbId).

import { Prisma } from '@prisma/client';
import { dropAdultTitles } from '@/lib/adult-content';
import { prisma } from '@/lib/prisma';
import { buildLibraryId } from '@/lib/library-id';
import { logError } from '@/lib/log-error';
import { countCacheRead } from '@/lib/monitoring';
import { multiSearch } from '@/lib/tmdb';
import { UnreadableTmdbAnswerError } from '@/lib/tmdb-answer';
import type { MediaTypeKey } from '@/lib/media-item-service';
import type { BeforeTmdb } from '@/lib/tmdb-request-limit';
import type { TmdbListItem } from '@/types/tmdb';

// SUFFICIENT_LOCAL_HITS: this many local hits skip TMDB entirely (raising it
// means more TMDB calls and richer results). DESIRED_TOTAL: cap on the merged
// list shown to the user.
const SUFFICIENT_LOCAL_HITS = 10;
const DESIRED_TOTAL = 24;

// word_similarity cutoff. The `<%` operator uses the GIN index at the default
// 0.6, which still lets "Terminal" / "Terminus" through for "Terminator", so
// candidates are over-fetched and filtered in JS at this stricter value. 0.7
// rejects "The Terminal" (0.64) for "Terminator" and keeps typos ("inceptin"
// → "Inception" 0.78, "godfath" → "The Godfather" 1.0).
const WORD_SIMILARITY_THRESHOLD = 0.7;

// Candidates fetched at the index's default threshold; larger than
// DESIRED_TOTAL because the JS filter usually drops 30-50% of them.
const CANDIDATE_POOL_SIZE = 60;

export interface MediaSearchHit {
  id:          string;       // canonical library id, e.g. "tmdb-movie-603"
  tmdbId:      number;
  mediaType:   'movie' | 'tv';
  title:       string;
  overview:    string | null;
  releaseDate: string | null;
  posterPath:  string | null;
  tmdbRating:  number | null;
  actors:      string;       // kept '' to preserve existing /api/search shape
  similarity?: number;       // local hits only; TMDB hits omit this
}

interface RawLocalRow {
  tmdbId:        number;
  mediaType:     string;
  title:         string;
  overview:      string | null;
  releaseDate:   string | null;
  posterPath:    string | null;
  tmdbRating:    number | null;
  similarity:    number;
}

// ─── Local DB search ──────────────────────────────────────────────────────────
// pg_trgm `<%` (word_similarity) uses the GIN index and compares per word, so
// "Terminator" doesn't match "Terminal" as bag-of-trigrams `%` would.
// The threshold is applied in JS, not in WHERE: `word_similarity(...) >= 0.7`
// in WHERE makes the planner choose a parallel seq scan (~30ms) over the GIN
// index scan (~5ms, measured on a 16k-row catalog).
// Tiebreakers: tmdbVoteCount desc, then tmdbRating desc, NULLS LAST. Vote
// count is the stronger popularity signal: a 9.5 with 12 votes ranks below
// a 7.8 with 50k.
export async function searchLocalMedia(args: {
  query:      string;
  year?:      number | null;
  mediaType?: 'movie' | 'tv' | null;
  limit?:     number;
}): Promise<MediaSearchHit[]> {
  const { query, year, mediaType, limit = DESIRED_TOTAL } = args;
  const needle = query.trim();
  if (!needle) return [];

  const yearClause = year != null
    ? Prisma.sql`AND substring("releaseDate", 1, 4) = ${String(year)}`
    : Prisma.sql``;
  const typeClause = mediaType != null
    ? Prisma.sql`AND "mediaType" = ${mediaType}`
    : Prisma.sql``;

  const rows = await prisma.$queryRaw<RawLocalRow[]>`
    SELECT
      "tmdbId",
      "mediaType",
      "title",
      "overview",
      "releaseDate",
      "posterPath",
      "tmdbRating",
      word_similarity(
        lower(immutable_unaccent(${needle})),
        lower(immutable_unaccent("title")) || ' ' || lower(coalesce(immutable_unaccent("originalTitle"), ''))
      ) AS similarity
    FROM "MediaItem"
    WHERE lower(immutable_unaccent(${needle})) <% (
      lower(immutable_unaccent("title")) || ' ' || lower(coalesce(immutable_unaccent("originalTitle"), ''))
    )
    AND "tmdbDeletedAt" IS NULL
    AND "adult" = false
    ${yearClause}
    ${typeClause}
    ORDER BY similarity DESC, "tmdbVoteCount" DESC NULLS LAST, "tmdbRating" DESC NULLS LAST
    LIMIT ${CANDIDATE_POOL_SIZE}
  `;

  return rows
    .filter((r) => r.similarity >= WORD_SIMILARITY_THRESHOLD)
    .slice(0, limit)
    .map(toHit);
}

function toHit(r: RawLocalRow): MediaSearchHit {
  const mediaType = r.mediaType as MediaTypeKey;
  return {
    id:          buildLibraryId(r.tmdbId, mediaType),
    tmdbId:      r.tmdbId,
    mediaType,
    title:       r.title,
    overview:    r.overview,
    releaseDate: r.releaseDate,
    posterPath:  r.posterPath,
    tmdbRating:  r.tmdbRating,
    actors:      '',
    similarity:  r.similarity,
  };
}

// ─── DB-first + TMDB fallback ─────────────────────────────────────────────────
//   local >= SUFFICIENT  → return local only      (source: 'db')
//   local < SUFFICIENT   → fetch TMDB
//                          local > 0 → merged     (source: 'mixed')
//                          local = 0 → tmdb only  (source: 'tmdb')
//   TMDB fails           → local, `incomplete`    (source: 'db'), also with no
//                          hits: the caller must not take that for "nothing found"
//   `beforeTmdb` refuses → throws what it threw: a short list would pass for
//                          the whole one
// TMDB results are deduped against local hits by (mediaType, tmdbId). Local
// hits come first: they render instantly and tend to be more relevant.
export interface SearchResponse {
  source:  'db' | 'mixed' | 'tmdb';
  results: MediaSearchHit[];
  // TMDb was needed and could not tell: there may be more titles than these.
  incomplete?: true;
}

export async function searchWithFallback(args: {
  query:       string;
  year?:       number | null;
  mediaType?:  'movie' | 'tv' | null;
  // The request limit of the route (lib/tmdb-request-limit.ts).
  beforeTmdb?: BeforeTmdb;
}): Promise<SearchResponse> {
  const { query, year, mediaType, beforeTmdb } = args;
  const needle = query.trim();
  if (!needle) return { source: 'db', results: [] };

  const localHits = await searchLocalMedia({ query: needle, year, mediaType, limit: DESIRED_TOTAL });

  const isEnough = localHits.length >= SUFFICIENT_LOCAL_HITS;
  countCacheRead('search', isEnough ? 'stored' : 'missing');
  if (isEnough) {
    return { source: 'db', results: localHits.slice(0, DESIRED_TOTAL) };
  }

  await beforeTmdb?.();
  let tmdbHits: MediaSearchHit[] = [];
  try {
    const answer = (await multiSearch(needle))?.results;
    if (!Array.isArray(answer)) throw new UnreadableTmdbAnswerError('TMDb answer cannot be read: search');
    const localKeys = new Set(localHits.map((h) => `${h.mediaType}-${h.tmdbId}`));

    const found = answer
      .filter((item): item is TmdbSearchItem =>
        item != null &&
        typeof item.id === 'number' &&
        (item.media_type === 'movie' || item.media_type === 'tv'),
      )
      .filter((item) => !localKeys.has(`${item.media_type}-${item.id}`));
    // Adult titles are no local hits, so TMDb would bring them back here.
    tmdbHits = (await dropAdultTitles(found)).map(tmdbItemToHit);

    if (year != null) {
      tmdbHits = tmdbHits.filter((h) => h.releaseDate?.startsWith(String(year)));
    }
    if (mediaType != null) {
      tmdbHits = tmdbHits.filter((h) => h.mediaType === mediaType);
    }
  } catch (err) {
    // TMDB unreachable or over quota (after the client's own retries).
    logError('[searchWithFallback] TMDB fallback failed', err);
    // Without a hit the route answers with an error.
    if (localHits.length > 0) countCacheRead('search', 'old_served');
    return { source: 'db', results: localHits, incomplete: true };
  }

  const merged = [...localHits, ...tmdbHits].slice(0, DESIRED_TOTAL);

  return {
    source:  localHits.length > 0 ? 'mixed' : 'tmdb',
    results: merged,
  };
}

type TmdbSearchItem = TmdbListItem & { id: number; media_type: 'movie' | 'tv' };

function tmdbItemToHit(item: TmdbSearchItem): MediaSearchHit {
  const isTV       = item.media_type === 'tv';
  const title      = (isTV ? item.name : item.title) ?? '';
  const releaseDate = (isTV ? item.first_air_date : item.release_date) ?? null;
  return {
    id:          buildLibraryId(item.id, item.media_type),
    tmdbId:      item.id,
    mediaType:   item.media_type,
    title,
    overview:    item.overview ?? null,
    releaseDate,
    posterPath:  item.poster_path ?? null,
    tmdbRating:  typeof item.vote_average === 'number' ? item.vote_average : null,
    actors:      '',
  };
}
