// Read layer for the /franchises sidebar: one user-scoped query over cached
// data, no TMDb calls and no MovieCollection refresh. A single $queryRaw with
// CTEs (per-collection metadata from partsJson + the user's owned-in-Nest
// counts) returns a page; keyset pagination on the sort column with a
// `collectionId` ASC tiebreaker keeps page boundaries stable across refreshes.

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

// TMDb names collections "<Name> Collection" and sometimes adds a year for
// reboots ("Death Race (2008) Collection"); the UI says "franchise" and needs
// neither suffix. Both are stripped repeatedly, so either order works:
//   "Death Race (2008) Collection" → "Death Race (2008)" → "Death Race"
//   "Death Race Collection (2008)" → "Death Race Collection"  → "Death Race"
// Only 4-digit years go ("Star Wars (Original)" stays). Render time only:
// stored data and search keep the original name.
export function stripCollectionSuffix(name: string): string {
  let cleaned = name;
  while (true) {
    const before = cleaned;
    cleaned = cleaned.replace(/\s*Collection\s*$/i, '').trim();
    cleaned = cleaned.replace(/\s*\(\d{4}\)\s*$/, '').trim();
    if (cleaned === before) break;
  }
  // Defensive: if every token was stripped away, fall back to the
  // source rather than rendering an empty string.
  return cleaned.length > 0 ? cleaned : name;
}

// The user's franchise poster overrides, keyed by collectionId, for an O(1)
// overlay per row without a join (e.g. GET /api/collections/[id]; the
// sidebar query overlays them inline). An empty map, not null, when the user
// has none.
export async function getFranchisePosterOverridesForUser(
  userId: string,
): Promise<Map<number, string>> {
  const rows = await prisma.userMovieCollection.findMany({
    where:  { userId },
    select: { collectionId: true, posterPathOverride: true },
  });
  const map = new Map<number, string>();
  for (const r of rows) map.set(r.collectionId, r.posterPathOverride);
  return map;
}

export type FranchiseSortKey =
  | 'weightedRating'
  | 'releaseDate'
  | 'ownedPercent';

export interface ListFranchisesForSidebarOptions {
  search?: string;
  limit?:  number;
  cursor?: string;
  sort?:   FranchiseSortKey;
}

export type FranchiseSidebarRow = {
  collectionId:      number;
  name:              string;
  posterPath:        string | null;
  weightedRating:    number | null;
  totalParts:        number;
  ownedNestCount:    number;
  ownedPercent:      number;            // 0..1, computed in SQL
  newestReleaseDate: string | null;     // ISO YYYY-MM-DD or null
};

export type ListFranchisesForSidebarResult = {
  items:      FranchiseSidebarRow[];
  nextCursor: string | null;
};

// `limit` has no default or cap:
//   * undefined → every matching row, no LIMIT, nextCursor = null (the
//                 /franchises page loads all and paginates client-side).
//   * a number  → LIMIT N+1 keyset pagination; the caller sanitizes
//                 user-supplied values.

// Sort key → SQL identifier on the `combined` SELECT. Only these three
// identifiers ever reach Prisma.raw; the sort param is checked against this
// map first. `weightedRating` maps to the derived `"franchiseScore"` (fame ×
// quality); the UI still labels it "Rating".
// The formula: the comment of `totalVoteCount` in prisma/schema.prisma.
const SORT_COLUMN: Record<FranchiseSortKey, string> = {
  weightedRating: '"franchiseScore"',
  releaseDate:    '"newestReleaseDate"',
  ownedPercent:   '"ownedPercent"',
};

// Cursor encodes (sortValue, collectionId) — the last row of the prior page.
// `s` carries the sort column's value (number for rating/percent, ISO date
// string for releaseDate, or null when the prior page ended in the NULLS-
// LAST tail). `id` is the secondary tiebreaker. Base64url-encoded JSON so
// it's safe in query strings.
type CursorPayload = { s: number | string | null; id: number };

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorPayload | null {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed  = JSON.parse(decoded) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const p = parsed as Partial<CursorPayload>;
    if (typeof p.id !== 'number' || !Number.isFinite(p.id)) return null;
    if (
      p.s !== null &&
      typeof p.s !== 'number' &&
      typeof p.s !== 'string'
    ) return null;
    return { s: p.s, id: p.id };
  } catch {
    return null;
  }
}

// Keyset predicate for `ORDER BY <sortCol> DESC NULLS LAST, "collectionId" ASC`
// after a cursor (curS, curId). The order is non-null rows (sortCol DESC, then
// id ASC), then null rows (id ASC); "after" depends on which group the cursor
// sits in.
function buildCursorPredicate(
  sortColSql: string,
  curS: number | string | null,
  curId: number,
): Prisma.Sql {
  const col = Prisma.raw(sortColSql);
  if (curS === null) {
    // Cursor is in the NULL tail: only later ids in the NULL group remain.
    return Prisma.sql`${col} IS NULL AND "collectionId" > ${curId}`;
  }
  // Cursor is in the non-null group. After it:
  //   (a) any NULL row, OR
  //   (b) a non-null row with strictly smaller sortVal, OR
  //   (c) a non-null row with the same sortVal but strictly larger id.
  return Prisma.sql`
    ${col} IS NULL
    OR ${col} < ${curS}
    OR (${col} = ${curS} AND "collectionId" > ${curId})
  `;
}

export async function listFranchisesForSidebar(
  userId: string,
  options: ListFranchisesForSidebarOptions = {},
): Promise<ListFranchisesForSidebarResult> {
  const {
    search,
    limit: rawLimit,
    cursor,
    sort   = 'weightedRating',
  } = options;

  // Validate sort against the whitelist BEFORE any Prisma.raw interpolation.
  // An unknown value would otherwise fall through to undefined and break the
  // ORDER BY — fail loud instead.
  const sortColSql = SORT_COLUMN[sort];
  if (!sortColSql) {
    throw new Error(`listFranchisesForSidebar: invalid sort key "${sort}"`);
  }

  // Resolve limit semantics — undefined means "no LIMIT, return all".
  const paginated = typeof rawLimit === 'number' && rawLimit > 0;
  const limit       = paginated ? Math.floor(rawLimit)    : 0;  // unused when !paginated
  const fetchLimit  = paginated ? limit + 1               : 0;
  const limitClause = paginated
    ? Prisma.sql`LIMIT ${fetchLimit}`
    : Prisma.empty;

  // Search filter — parameterized, ILIKE for case-insensitive match. Empty
  // string is treated as "no filter".
  const searchClause = search && search.trim().length > 0
    ? Prisma.sql`AND mc."name" ILIKE ${'%' + search.trim() + '%'}`
    : Prisma.empty;

  let cursorClause: Prisma.Sql = Prisma.empty;
  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (decoded) {
      cursorClause = Prisma.sql`WHERE ${buildCursorPredicate(sortColSql, decoded.s, decoded.id)}`;
    }
    // Malformed cursor → silently treat as first page (same robustness as
    // /nest's createdAt cursor; surface UI never sends garbage anyway).
  }

  const orderBy = Prisma.sql`ORDER BY ${Prisma.raw(sortColSql)} DESC NULLS LAST, "collectionId" ASC`;

  // One round trip. CTEs:
  //   `released_parts` - one row per RELEASED part (well-formed releaseDate
  //             <= today); mirrors `isReleasedCollectionPart` in
  //             lib/movie-collection-service.ts.
  //   `mc`    - collection metadata + released-part counts. Holds the
  //             visibility rule: >= 2 released parts (1 released + 1
  //             announced never shows), not soft-deleted, not hidden
  //             (`hiddenReason`: a compilation, not a series). All-adult
  //             collections have no parts (mapTmdbToMovieCollectionRow).
  //   `owned` - the user's owned-in-Nest count of RELEASED parts.
  //   `overrides` - the user's poster overrides; the effective poster is
  //             COALESCE(override, mc.posterPath).
  // The final SELECT computes ownedPercent and applies cursor + sort.
  const rows = await prisma.$queryRaw<Array<{
    collectionId:      number;
    name:              string;
    posterPath:        string | null;
    weightedRating:    number | null;
    totalParts:        number;
    ownedNestCount:    number;
    ownedPercent:      number;
    newestReleaseDate: string | null;
  }>>`
    WITH
      released_parts AS (
        SELECT
          mc.id                            AS "collectionId",
          (elem->>'tmdbId')::int           AS "partTmdbId",
          (elem->>'releaseDate')::date     AS "releaseDate"
        FROM "MovieCollection" mc,
             jsonb_array_elements(mc."partsJson") AS elem
        WHERE mc."tmdbDeletedAt" IS NULL
          AND mc."hiddenReason" IS NULL
          AND elem->>'releaseDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
          AND (elem->>'releaseDate')::date <= CURRENT_DATE
          AND elem->>'tmdbId' IS NOT NULL
      ),
      released_agg AS (
        SELECT
          "collectionId",
          COUNT(*)::int            AS "totalParts",
          MAX("releaseDate")::text AS "newestReleaseDate"
        FROM released_parts
        GROUP BY "collectionId"
      ),
      mc AS (
        SELECT
          mc.id,
          mc."name",
          mc."posterPath",
          mc."weightedRating",
          mc."totalVoteCount",
          ra."totalParts",
          ra."newestReleaseDate"
        FROM "MovieCollection" mc
        JOIN released_agg ra ON ra."collectionId" = mc.id
        WHERE mc."tmdbDeletedAt" IS NULL
          AND mc."hiddenReason" IS NULL
          AND ra."totalParts" >= 2
          ${searchClause}
      ),
      owned AS (
        SELECT
          rp."collectionId",
          COUNT(DISTINCT mi.id)::int AS "ownedNestCount"
        FROM released_parts rp
        JOIN "MediaItem" mi
          ON mi."tmdbId"    = rp."partTmdbId"
          AND mi."mediaType" = 'movie'
        JOIN "UserMedia" um
          ON um."mediaItemId" = mi.id
          AND um."userId"     = ${userId}
          AND um."inWishList" = false
        GROUP BY rp."collectionId"
      ),
      overrides AS (
        SELECT
          "collectionId",
          "posterPathOverride"
        FROM "UserMovieCollection"
        WHERE "userId" = ${userId}
      ),
      combined AS (
        SELECT
          mc.id                                       AS "collectionId",
          mc."name"                                   AS "name",
          -- Effective poster: per-user override wins over the cached
          -- global default. Override row's existence IS the override
          -- (see UserMovieCollection schema note); LEFT JOIN means
          -- NULL when no row exists → COALESCE falls back to
          -- mc."posterPath". Same semantic as the detail-route overlay
          -- in app/api/collections/[id]/route.ts.
          COALESCE(o2."posterPathOverride", mc."posterPath")
                                                      AS "posterPath",
          mc."weightedRating"                         AS "weightedRating",
          mc."totalParts"::int                        AS "totalParts",
          mc."newestReleaseDate"                      AS "newestReleaseDate",
          COALESCE(o."ownedNestCount", 0)::int        AS "ownedNestCount",
          CASE WHEN mc."totalParts" > 0
            THEN LEAST(1.0, GREATEST(0.0,
              COALESCE(o."ownedNestCount", 0)::float / mc."totalParts"::float
            ))
            ELSE 0
          END                                         AS "ownedPercent",
          -- franchise-score: log10(totalVoteCount+1)² × weightedRating.
          -- COALESCE NULL → 0 so pre-backfill rows fall to the score-tail
          -- gracefully instead of poisoning the ORDER BY with NULLs.
          -- Multiplying by weightedRating leaves NULL when weightedRating
          -- IS NULL → NULLS LAST puts those at the very bottom.
          POWER(LOG(COALESCE(mc."totalVoteCount", 0)::numeric + 1), 2)
            * mc."weightedRating"                     AS "franchiseScore"
        FROM mc
        LEFT JOIN owned     o  ON o."collectionId"  = mc.id
        LEFT JOIN overrides o2 ON o2."collectionId" = mc.id
      )
    SELECT *
    FROM combined
    ${cursorClause}
    ${orderBy}
    ${limitClause}
  `;

  // No-limit mode: every row is part of the page, cursor pagination N/A.
  if (!paginated) {
    return { items: rows, nextCursor: null };
  }

  // Slice off the lookahead row to compute nextCursor.
  const hasMore = rows.length > limit;
  const items   = hasMore ? rows.slice(0, limit) : rows;

  let nextCursor: string | null = null;
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1];
    // Pull the sort-column value off the last item for cursor encoding.
    // Type stays parallel to the column: rating/percent → number|null,
    // releaseDate → string|null.
    const sortVal =
      sort === 'weightedRating' ? last.weightedRating
      : sort === 'ownedPercent' ? last.ownedPercent
      : last.newestReleaseDate;
    nextCursor = encodeCursor({ s: sortVal ?? null, id: last.collectionId });
  }

  return { items, nextCursor };
}
