// Top Directors / Top Actors for the People page, computed from
// TopMovieRanking + PersonCredit at request time and cached in memory for
// one hour.
//
// Score: SUM(101 - rank) over every TopMovieRanking row the person is
// credited on (rank 1 → 100 pts, rank 100 → 1 pt). The rank is the place that
// is shown in a rating top and the stored one in a revenue top (TOP_PLACES in
// lib/ranking-service.ts). Duplicate PersonCredit rows on one movie count twice;
// rare, and it does not change the top 20.
// Adult titles do not count (lib/adult-content.ts); who is left has an ordinary
// work, so nobody hidden is listed.

import { prisma } from '@/lib/prisma';
import { TOP_PLACES } from '@/lib/ranking-service';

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
    JOIN (${TOP_PLACES}) r  ON r."tmdbId"    = pc."mediaId"
                             AND r."mediaType" = pc."mediaType"
    LEFT JOIN "MediaItem" m   ON m."tmdbId"    = pc."mediaId"
                             AND m."mediaType" = pc."mediaType"
    WHERE pc.job = 'Director'
      AND NOT COALESCE(m.adult, pc.adult)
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
    JOIN (${TOP_PLACES}) r  ON r."tmdbId"    = pc."mediaId"
                             AND r."mediaType" = pc."mediaType"
    LEFT JOIN "MediaItem" m   ON m."tmdbId"    = pc."mediaId"
                             AND m."mediaType" = pc."mediaType"
    WHERE (
        pc.department = 'Acting'
        OR (pc.department IS NULL AND pc.character IS NOT NULL AND pc.job IS NULL)
      )
      AND NOT COALESCE(m.adult, pc.adult)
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
