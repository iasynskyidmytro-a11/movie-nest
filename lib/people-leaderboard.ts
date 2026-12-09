// Top Directors / Top Actors for the People page, computed from
// TopMovieRanking + PersonCredit at request time and cached in memory for
// one hour.
//
// Score: SUM(101 - rank) over every TopMovieRanking row the person is
// credited on (rank 1 → 100 pts, rank 100 → 1 pt). Duplicate PersonCredit
// rows on one movie count twice; rare, and it does not change the top 20.

import { prisma } from '@/lib/prisma';

export type Role = 'director' | 'actor';

export interface TopPerson {
  id:             string;
  tmdbPersonId:   number;
  name:           string;
  profilePath:    string | null;
  knownForDept:   string | null;
  score:          number;
  topAppearances: number;
  bestRank:       number;
}

interface CacheEntry {
  data:      TopPerson[];
  expiresAt: number;
}

const CACHE_TTL_MS = 60 * 60 * 1000;  // 1 hour
const cache = new Map<string, CacheEntry>();

// Test-only: lets unit tests reset cache between cases. Not exported as a
// stable API — module-level `cache` is an implementation detail.
export function _resetLeaderboardCacheForTests(): void {
  cache.clear();
}

/**
 * Top N people for a role, ordered by accumulated TopMovieRanking score.
 * Cached per `${role}-${limit}` in process memory, so the JOIN runs at most
 * once an hour; a server restart clears it.
 */
export async function getTopPeople(
  role:  Role,
  limit: number,
): Promise<TopPerson[]> {
  const cacheKey = `${role}-${limit}`;
  const now = Date.now();

  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const data =
    role === 'director'
      ? await queryTopDirectors(limit)
      : await queryTopActors(limit);

  cache.set(cacheKey, { data, expiresAt: now + CACHE_TTL_MS });
  return data;
}

// ─── Queries ──────────────────────────────────────────────────────────────────
// Two near-identical queries kept side-by-side rather than
// parameterised, because the WHERE clause for actors uses an OR-tree
// that doesn't compose cleanly with a single tagged template.

// Directors: strict `job = 'Director'`. Department='Directing' would also
// match Co-Director, 1st AD, etc — false positives we want to skip.
async function queryTopDirectors(limit: number): Promise<TopPerson[]> {
  const rows = await prisma.$queryRaw<RawRow[]>`
    SELECT
      p.id,
      p."tmdbPersonId",
      p.name,
      p."profilePath",
      p."knownForDept",
      SUM(101 - r.rank)::int          AS score,
      COUNT(DISTINCT (r.year, r.sort))::int AS "topAppearances",
      MIN(r.rank)::int                AS "bestRank"
    FROM "PersonCredit" pc
    JOIN "Person" p           ON p.id = pc."personId"
    JOIN "TopMovieRanking" r  ON r."tmdbId"    = pc."mediaId"
                             AND r."mediaType" = pc."mediaType"
    WHERE pc.job = 'Director'
      AND p."tmdbDeletedAt" IS NULL
    GROUP BY
      p.id,
      p."tmdbPersonId",
      p.name,
      p."profilePath",
      p."knownForDept"
    ORDER BY score DESC
    LIMIT ${limit};
  `;
  return rows.map(toTopPerson);
}

// Actors: department='Acting' OR (NULL department + character set + no job).
// The OR-arm catches credits ingested via /people/import, which often store
// department=NULL but always carry a `character` for cast roles.
async function queryTopActors(limit: number): Promise<TopPerson[]> {
  const rows = await prisma.$queryRaw<RawRow[]>`
    SELECT
      p.id,
      p."tmdbPersonId",
      p.name,
      p."profilePath",
      p."knownForDept",
      SUM(101 - r.rank)::int          AS score,
      COUNT(DISTINCT (r.year, r.sort))::int AS "topAppearances",
      MIN(r.rank)::int                AS "bestRank"
    FROM "PersonCredit" pc
    JOIN "Person" p           ON p.id = pc."personId"
    JOIN "TopMovieRanking" r  ON r."tmdbId"    = pc."mediaId"
                             AND r."mediaType" = pc."mediaType"
    WHERE (
        pc.department = 'Acting'
        OR (pc.department IS NULL AND pc.character IS NOT NULL AND pc.job IS NULL)
      )
      AND p."tmdbDeletedAt" IS NULL
    GROUP BY
      p.id,
      p."tmdbPersonId",
      p.name,
      p."profilePath",
      p."knownForDept"
    ORDER BY score DESC
    LIMIT ${limit};
  `;
  return rows.map(toTopPerson);
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

interface RawRow {
  id:             string;
  tmdbPersonId:   number;
  name:           string;
  profilePath:    string | null;
  knownForDept:   string | null;
  score:          number | bigint;
  topAppearances: number | bigint;
  bestRank:       number | bigint;
}

// Postgres aggregate columns can come back as `bigint` from $queryRaw
// even after explicit ::int casts in some Prisma versions; coerce to
// plain `number` so downstream JSON serialisation stays clean.
function toTopPerson(r: RawRow): TopPerson {
  return {
    id:             r.id,
    tmdbPersonId:   r.tmdbPersonId,
    name:           r.name,
    profilePath:    r.profilePath,
    knownForDept:   r.knownForDept,
    score:          Number(r.score),
    topAppearances: Number(r.topAppearances),
    bestRank:       Number(r.bestRank),
  };
}
