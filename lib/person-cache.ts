import { adultMark, includesOrdinaryWork } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import {
  getPersonDetails,
  getPersonCombinedCredits,
  TmdbHttpError,
} from '@/lib/tmdb';
import { assertAnswerIsFor, assertHasName } from '@/lib/tmdb-answer';
import type { Person } from '@prisma/client';
import type { TmdbPersonCombinedCredits, TmdbPersonCredit } from '@/types/tmdb';

const DETAILS_TTL_MS = 90 * 24 * 60 * 60 * 1000;

// Two-tier credits TTL by TMDb popularity: a working actor's filmography
// changes a few times a year, the long tail's rarely. Rows with NULL
// popularity (prefilled, never opened) stay in the cold tier until
// refreshPersonCache fills `popularity`. Only the most popular people reach
// the hot threshold.
const CREDITS_TTL_HOT_MS  = 30 * 24 * 60 * 60 * 1000;
const CREDITS_TTL_COLD_MS = 90 * 24 * 60 * 60 * 1000;
const POPULARITY_HOT_THRESHOLD = 5;

export function isDetailsStale(
  person: Pick<Person, 'detailsSyncedAt'>
): boolean {
  if (!person.detailsSyncedAt) return true;
  return Date.now() - person.detailsSyncedAt.getTime() > DETAILS_TTL_MS;
}

export function isCreditsStale(
  person: Pick<Person, 'creditsSyncedAt' | 'popularity'>
): boolean {
  if (!person.creditsSyncedAt) return true;
  const ttl =
    (person.popularity ?? 0) >= POPULARITY_HOT_THRESHOLD
      ? CREDITS_TTL_HOT_MS
      : CREDITS_TTL_COLD_MS;
  return Date.now() - person.creditsSyncedAt.getTime() > ttl;
}

function parseTmdbDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return isNaN(d.getTime()) ? null : d;
}

type CreditInsert = {
  tmdbCreditId: string;
  mediaId: number;
  mediaType: string;
  // The mark of the title in the answer; absent when the answer does not tell.
  adult?: boolean;
  title: string | null;
  originalTitle: string | null;
  character: string | null;
  job: string | null;
  department: string | null;
  releaseDate: Date | null;
  posterPath: string | null;
  popularity: number | null;
  voteAverage: number | null;
  voteCount: number | null;
  episodeCount: number | null;
};

// ─── Credit relevance filter ─────────────────────────────────────────────────
// Trims TMDB combined_credits noise: talk shows, awards, making-of specials,
// and self-appearances that aren't useful for a personal movie/TV library.

const NOISE_TITLE_KEYWORDS = [
  'jimmy kimmel live',
  'the tonight show',
  'late night',
  'late show',
  'celebrities uncensored',
  'made in hollywood',
  'behind the scenes',
  'making of',
  'mtv movie',
  'academy awards',
  'golden globes',
  'critics choice',
  'red carpet',
  'comic-con',
  'entertainment tonight',
  'access hollywood',
  'the view',
  'today',
  'good morning america',
];

const RELEVANT_CREW_JOBS = new Set([
  'Director',
  'Creator',
  'Writer',
  'Screenplay',
  'Story',
  'Teleplay',
]);

const RELEVANT_CREW_DEPARTMENTS = new Set(['Directing', 'Writing']);

function hasNoiseKeyword(title: unknown): boolean {
  if (typeof title !== 'string' || !title) return false;
  const t = title.toLowerCase();
  return NOISE_TITLE_KEYWORDS.some((k) => t.includes(k));
}

function isSelfAppearance(character: unknown): boolean {
  if (typeof character !== 'string') return true; // missing → exclude
  const c = character.trim();
  if (c === '') return true;
  if (c === 'Self' || c.startsWith('Self ')) return true;
  const lower = c.toLowerCase();
  if (lower.includes('himself')) return true;
  if (lower.includes('herself')) return true;
  if (lower.includes('themselves')) return true;
  return false;
}

// Both TMDB raw shape (`release_date` / `first_air_date`) and our DB/API
// normalised shape (`releaseDate`).
type CreditLike = Partial<TmdbPersonCredit> & {
  mediaType?: string;
  releaseDate?: string | Date | null;
};

// Empty strings, "0000-00-00" stubs, and missing values all count as "no
// real date" → filter out.
function hasReleaseDate(item: CreditLike): boolean {
  const candidates = [
    item?.release_date,
    item?.first_air_date,
    item?.releaseDate,
  ];
  for (const v of candidates) {
    if (v == null) continue;
    if (v instanceof Date) return !isNaN(v.getTime());
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (trimmed && trimmed !== '0000-00-00') return true;
    }
  }
  return false;
}

// Credits with a future release date represent announced/scheduled projects
// that haven't actually been released yet. They have no useful filmography
// value until they ship — exclude them.
function isReleased(item: CreditLike): boolean {
  const date =
    item?.release_date ?? item?.first_air_date ?? item?.releaseDate;

  if (!date) return false;

  const parsed = date instanceof Date ? date : new Date(date);

  if (isNaN(parsed.getTime())) return false;

  return parsed <= new Date();
}

// Accepts the raw TMDB combined_credits item plus the bucket it came from.
// Returns true if the credit is worth keeping in the filmography view.
//
// The mark `adult` must not be looked at here: this filter also decides what a
// refresh writes back, so stored works that TMDb marks later would be deleted
// instead of hidden.
export function isRelevantCredit(
  item: CreditLike | null | undefined,
  kind: 'cast' | 'crew'
): boolean {
  if (!item) return false;
  const mediaType = item.media_type ?? item.mediaType;
  if (mediaType !== 'movie' && mediaType !== 'tv') return false;

  if (!hasReleaseDate(item)) return false;

  if (!isReleased(item)) return false;

  if (hasNoiseKeyword(item.title ?? item.name)) return false;

  if (kind === 'cast') {
    return !isSelfAppearance(item.character);
  }

  // Crew: keep only meaningful authorship roles.
  const job = typeof item.job === 'string' ? item.job : null;
  const dept = typeof item.department === 'string' ? item.department : null;
  if (job && RELEVANT_CREW_JOBS.has(job)) return true;
  if (dept && RELEVANT_CREW_DEPARTMENTS.has(dept)) return true;
  return false;
}

/**
 * Throws unless the filmography is that of the person who was asked for. It is
 * an answer of its own beside the details, and who is hidden follows from it.
 */
export function assertFilmographyIsFor(tmdbPersonId: number, credits: TmdbPersonCombinedCredits): void {
  assertAnswerIsFor('filmography of person', tmdbPersonId, credits);
}

/** The works of an answer that a filmography is made of, adult ones included. */
export function relevantCredits(credits: TmdbPersonCombinedCredits) {
  return {
    cast: (Array.isArray(credits.cast) ? credits.cast : []).filter((c) => isRelevantCredit(c, 'cast')),
    crew: (Array.isArray(credits.crew) ? credits.crew : []).filter((c) => isRelevantCredit(c, 'crew')),
  };
}

/** The rule of lib/adult-content.ts for a person whose works are not stored: hidden when flagged and without an ordinary work. */
export async function isHiddenByTmdb(flagged: boolean, credits: TmdbPersonCombinedCredits): Promise<boolean> {
  if (!flagged) return false;
  const { cast, crew } = relevantCredits(credits);
  return !(await includesOrdinaryWork([...cast, ...crew]));
}

function buildCastRow(c: TmdbPersonCredit): CreditInsert | null {
  if (!c?.credit_id || typeof c.id !== 'number') return null;
  return {
    tmdbCreditId: String(c.credit_id),
    mediaId: c.id,
    mediaType: String(c.media_type ?? ''),
    ...adultMark(c),
    title: c.title ?? c.name ?? null,
    originalTitle: c.original_title ?? c.original_name ?? null,
    character: typeof c.character === 'string' ? c.character : null,
    job: null,
    // Must match lib/media-item-service.ts:pickPeopleFromMovie/TV, the other
    // writer of cast PersonCredit rows.
    department: 'Acting',
    releaseDate: parseTmdbDate(c.release_date ?? c.first_air_date),
    posterPath: c.poster_path ?? null,
    popularity: typeof c.popularity === 'number' ? c.popularity : null,
    voteAverage: typeof c.vote_average === 'number' ? c.vote_average : null,
    voteCount: typeof c.vote_count === 'number' ? c.vote_count : null,
    episodeCount: typeof c.episode_count === 'number' ? c.episode_count : null,
  };
}

function buildCrewRow(c: TmdbPersonCredit): CreditInsert | null {
  if (!c?.credit_id || typeof c.id !== 'number') return null;
  return {
    tmdbCreditId: String(c.credit_id),
    mediaId: c.id,
    mediaType: String(c.media_type ?? ''),
    ...adultMark(c),
    title: c.title ?? c.name ?? null,
    originalTitle: c.original_title ?? c.original_name ?? null,
    character: null,
    job: typeof c.job === 'string' ? c.job : null,
    department: typeof c.department === 'string' ? c.department : null,
    releaseDate: parseTmdbDate(c.release_date ?? c.first_air_date),
    posterPath: c.poster_path ?? null,
    popularity: typeof c.popularity === 'number' ? c.popularity : null,
    voteAverage: typeof c.vote_average === 'number' ? c.vote_average : null,
    voteCount: typeof c.vote_count === 'number' ? c.vote_count : null,
    episodeCount: typeof c.episode_count === 'number' ? c.episode_count : null,
  };
}

// The works to write, each with its mark. `stored` are the works that the refresh
// is about to replace:
//   - an adult work is written again when it was stored, so it is hidden and not
//     lost; one that was not stored is new adult content and is left out;
//   - an answer without the mark leaves the stored one, and a new work gets
//     `false`: an unknown mark hides nothing.
function withMarks(
  works: CreditInsert[],
  stored: Array<{ mediaType: string; mediaId: number; adult: boolean }>,
): Array<CreditInsert & { adult: boolean }> {
  const titleOf = (work: { mediaType: string; mediaId: number }) => `${work.mediaType}:${work.mediaId}`;
  const storedMarks = new Map<string, boolean>();
  for (const work of stored) storedMarks.set(titleOf(work), work.adult || storedMarks.get(titleOf(work)) === true);
  return works.flatMap((work) => {
    const before = storedMarks.get(titleOf(work));
    if (work.adult === true && before === undefined) return [];
    return [{ ...work, adult: work.adult ?? before ?? false }];
  });
}

const inFlight = new Map<number, Promise<boolean>>();

/** False when it failed, and what is stored stays as it was. That TMDb has no such person is an answer. */
export function refreshPersonCache(tmdbPersonId: number): Promise<boolean> {
  const existing = inFlight.get(tmdbPersonId);
  if (existing) return existing;

  const promise = (async () => {
    try {
      console.log(`Refreshing stale person cache: ${tmdbPersonId}`);
      const [details, credits] = await Promise.all([
        getPersonDetails(tmdbPersonId),
        getPersonCombinedCredits(tmdbPersonId),
      ]);
      assertAnswerIsFor('person', tmdbPersonId, details);
      assertHasName('person', tmdbPersonId, details.name);
      assertFilmographyIsFor(tmdbPersonId, credits);

      // Need person.id (cuid) for the FK in PersonCredit rows.
      const existingPerson = await prisma.person.findUnique({
        where: { tmdbPersonId },
        select: {
          id: true,
          personCredits: { select: { mediaType: true, mediaId: true, adult: true } },
        },
      });
      if (!existingPerson) {
        console.warn(
          `refreshPersonCache: Person ${tmdbPersonId} not in DB - skipping cache refresh`
        );
        return true;
      }

      // Noise (talk shows, self-appearances) is filtered before rows are built.
      // tmdbCreditId is globally unique in TMDB; dedup in case one credit_id
      // appears in both arrays.
      const { cast, crew } = relevantCredits(credits);
      const originalTotal = (credits.cast?.length ?? 0) + (credits.crew?.length ?? 0);
      const keptTotal = cast.length + crew.length;
      console.log(
        `Filtered person credits: kept ${keptTotal} / original ${originalTotal}`
      );

      const allCredits: CreditInsert[] = [];
      for (const c of cast) {
        const row = buildCastRow(c);
        if (row) allCredits.push(row);
      }
      for (const c of crew) {
        const row = buildCrewRow(c);
        if (row) allCredits.push(row);
      }
      const dedup = new Map<string, CreditInsert>();
      for (const r of allCredits) dedup.set(r.tmdbCreditId, r);
      const creditRows = withMarks(Array.from(dedup.values()), existingPerson.personCredits);

      const now = new Date();

      // Atomic: details + wipe + insert + timestamps. If anything fails the
      // whole transaction rolls back; we never end up with half-updated data
      // or orphaned credits.
      await prisma.$transaction([
        prisma.person.update({
          where: { tmdbPersonId },
          data: {
            name: details.name,
            ...adultMark(details),
            originalName: details.original_name ?? null,
            profilePath: details.profile_path ?? null,
            knownForDept: details.known_for_department ?? null,
            gender: details.gender ?? null,
            birthday: parseTmdbDate(details.birthday),
            deathday: parseTmdbDate(details.deathday),
            placeOfBirth: details.place_of_birth ?? null,
            biography: details.biography ?? null,
            popularity: details.popularity ?? null,
            imdbId: details.external_ids?.imdb_id ?? null,
            alsoKnownAs: Array.isArray(details.also_known_as)
              ? details.also_known_as
              : [],
            detailsSyncedAt: now,
            creditsSyncedAt: now,
            // A 200 from TMDb proves the person exists: clear any earlier
            // soft-delete in the same UPDATE (as refreshMediaItem does).
            tmdbDeletedAt: null,
          },
        }),
        prisma.personCredit.deleteMany({
          where: { personId: existingPerson.id },
        }),
        prisma.personCredit.createMany({
          data: creditRows.map((r) => ({ ...r, personId: existingPerson.id })),
          skipDuplicates: true,
        }),
      ]);
    } catch (error) {
      // 404 from getPersonDetails / getPersonCombinedCredits means the person
      // is gone from TMDb (deleted, merged, takedown). Soft-delete locally so
      // read paths can hide the row and we don't retry indefinitely on every
      // stale-check. Symmetric clearing happens on the next successful 200.
      if (error instanceof TmdbHttpError && error.status === 404) {
        await prisma.person.updateMany({
          where: { tmdbPersonId },
          data:  { tmdbDeletedAt: new Date() },
        });
      } else {
        // Transient (5xx / network / Prisma) — leave the row alone so the next
        // TTL-driven read retries naturally. detailsSyncedAt stays old, so the
        // staleness check will fire again on the next access.
        logError(`Failed to refresh person ${tmdbPersonId}`, error, 'Failed to refresh a person');
        return false;
      }
    } finally {
      inFlight.delete(tmdbPersonId);
    }
    return true;
  })();

  // The soft-delete above can fail as well. Who waits for the refresh is told;
  // most callers do not wait, and without this it would be an unhandled
  // rejection, which Next.js prints whole.
  promise.catch((error: unknown) => logError(`Failed to mark person ${tmdbPersonId} as deleted`, error, 'Failed to mark a person as deleted'));

  inFlight.set(tmdbPersonId, promise);
  return promise;
}
