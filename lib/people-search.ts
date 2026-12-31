// The two searches for people: over the shared Person catalog, behind POST
// /api/people/search, and at TMDb, behind that route and /api/people/search-tmdb.
//
// In the catalog a person is found by any part of the name: a plain substring, no
// fuzzy matching, so a typing error finds nobody here and the route asks TMDb. The
// rules of the comparison are the SQL function person_search_key(): the column
// "searchName" keeps the key of every name, the query gets its key here.

import { Prisma } from '@prisma/client';
import { dropAdultTitles, isMarkedAdult, PERSON_IS_VISIBLE, readPersonMarks } from '@/lib/adult-content';
import { isCreditsStale } from '@/lib/person-cache';
import { prisma } from '@/lib/prisma';
import { searchPerson } from '@/lib/tmdb';
import { UnreadableTmdbAnswerError } from '@/lib/tmdb-answer';
import type { TmdbListItem, TmdbPersonListItem } from '@/types/tmdb';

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
 * TMDb 404) and hidden ones (lib/adult-content.ts) are left out: no dead-end
 * clicks. A query with nothing to compare by ("-") finds nobody.
 */
export async function searchLocalPeople(query: string): Promise<PersonSearchHit[]> {
  // PostgreSQL refuses a NUL in a text, so no name has one.
  if (query.includes('\0')) return [];

  // The key of the query is a subquery so that it is computed once and not for
  // every row. `tmdbPersonId` settles ties: a parallel scan has no order.
  const needle = Prisma.sql`(SELECT person_search_key(${query}))`;
  return prisma.$queryRaw<PersonSearchHit[]>`
    SELECT p."id", p."tmdbPersonId", p."name", p."profilePath", p."knownForDept"
    FROM "Person" p
    WHERE p."tmdbDeletedAt" IS NULL
      AND ${needle} <> ''
      AND strpos(p."searchName", ${needle}) > 0
      AND ${PERSON_IS_VISIBLE}
    ORDER BY p."popularity" DESC NULLS LAST, p."name" ASC, p."tmdbPersonId" ASC
    LIMIT ${MAX_RESULTS}
  `;
}

export type TmdbPersonHit = TmdbPersonListItem & { id: number; name: string; known_for: TmdbListItem[] };

/**
 * Up to 20 people whom TMDb finds, without the hidden ones, and without the adult
 * works in `known_for`. TMDb is asked for flagged people as well: without them it
 * would leave out the ones who play in ordinary films. Such a person needs an
 * ordinary work, in `known_for` or in the catalogue.
 */
export async function searchTmdbPeople(query: string): Promise<TmdbPersonHit[]> {
  const data = await searchPerson(query, { includeAdult: true });
  // Without a list the answer does not say that there is nobody.
  if (!Array.isArray(data?.results)) throw new UnreadableTmdbAnswerError('TMDb answer cannot be read: people search');
  const people = data.results.filter(
    (p): p is TmdbPersonListItem & { id: number; name: string } =>
      p && typeof p.id === 'number' && typeof p.name === 'string',
  );
  const worksOf = (p: TmdbPersonListItem) => (Array.isArray(p.known_for) ? p.known_for : []).filter((work) => work != null);
  const [ordinary, marks] = await Promise.all([
    dropAdultTitles(people.flatMap(worksOf)).then((works) => new Set(works)),
    readPersonMarks(people.map((p) => p.id)),
  ]);
  return people
    .map((p) => ({ ...p, known_for: worksOf(p).filter((work) => ordinary.has(work)) }))
    .filter((p) => {
      const stored = marks.get(p.id);
      // The page of such a person answers 404 without asking TMDb.
      if (stored?.adult && !stored.hasOrdinaryWork && !isCreditsStale(stored)) return false;
      return !isMarkedAdult(p) || p.known_for.length > 0 || stored?.hasOrdinaryWork === true;
    })
    .slice(0, MAX_RESULTS);
}
