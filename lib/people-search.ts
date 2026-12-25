// Search over the shared Person catalog, behind POST /api/people/search. A
// person is found by any part of the name: a plain substring, no fuzzy
// matching, so a typing error finds nobody here and the route asks TMDb. The
// rules of the comparison are the SQL function person_search_key(): the column
// "searchName" keeps the key of every name, the query gets its key here.

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

const MAX_RESULTS = 20;

export interface PersonSearchHit {
  id:           string;
  tmdbPersonId: number;
  name:         string;
  profilePath:  string | null;
  knownForDept: string | null;
}

/**
 * Up to 20 people whose name contains `query`, the best known first and those
 * without a popularity last. Soft-deleted people (`tmdbDeletedAt`, set on a
 * TMDb 404) are left out: no dead-end clicks. A query with nothing to compare
 * by ("-") finds nobody.
 */
export async function searchLocalPeople(query: string): Promise<PersonSearchHit[]> {
  // PostgreSQL refuses a NUL in a text, so no name has one.
  if (query.includes('\0')) return [];

  // The key of the query is a subquery so that it is computed once and not for
  // every row. `tmdbPersonId` settles ties: a parallel scan has no order.
  const needle = Prisma.sql`(SELECT person_search_key(${query}))`;
  return prisma.$queryRaw<PersonSearchHit[]>`
    SELECT "id", "tmdbPersonId", "name", "profilePath", "knownForDept"
    FROM "Person"
    WHERE "tmdbDeletedAt" IS NULL
      AND ${needle} <> ''
      AND strpos("searchName", ${needle}) > 0
    ORDER BY "popularity" DESC NULLS LAST, "name" ASC, "tmdbPersonId" ASC
    LIMIT ${MAX_RESULTS}
  `;
}
