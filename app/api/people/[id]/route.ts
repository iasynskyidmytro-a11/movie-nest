import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { isMarkedAdult, isPersonHidden } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { countCacheRead } from '@/lib/monitoring';
import { prisma } from '@/lib/prisma';
import {
  getPersonDetails,
  getPersonCombinedCredits,
  TmdbHttpError,
} from '@/lib/tmdb';
import {
  assertFilmographyIsFor,
  isDetailsStale,
  isCreditsStale,
  isHiddenByTmdb,
  refreshPersonCache,
  relevantCredits,
} from '@/lib/person-cache';
import { assertAnswerIsFor } from '@/lib/tmdb-answer';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';
import type { Person as PersonRow, PersonCredit } from '@prisma/client';
import { noStore } from '@/lib/no-store';
import type { TmdbPersonCombinedCredits, TmdbPersonDetails } from '@/types/tmdb';

interface Params {
  params: Promise<{ id: string }>;
}

type LibraryStatus = {
  mediaItemId: string | null;
  userMediaId: string | null;
  inLibrary: boolean;
  inWatchList: boolean;
  inWishList: boolean;
};

const EMPTY_LIBRARY_STATUS: LibraryStatus = {
  mediaItemId: null,
  userMediaId: null,
  inLibrary: false,
  inWatchList: false,
  inWishList: false,
};

// Stable response shape for the People page, regardless of DB hit / TMDB fallback.
type PersonResponse = {
  source: 'db' | 'tmdb';
  // TMDb was needed and could not tell: this is what is stored, and the details
  // or a part of the works may be missing.
  incomplete?: true;
  person: {
    tmdbPersonId: number;
    name: string;
    originalName: string | null;
    biography: string | null;
    knownForDepartment: string | null;
    gender: number | null;
    birthday: string | null;
    deathday: string | null;
    placeOfBirth: string | null;
    profilePath: string | null;
    homepage: string | null;
    popularity: number | null;
    alsoKnownAs: string[];
    imdbId: string | null;
  };
  credits: {
    cast: Array<{
      tmdbId: number;
      mediaType: string;
      title: string;
      character: string | null;
      posterPath: string | null;
      releaseDate: string | null;
      voteAverage: number | null;
      voteCount: number | null;
      episodeCount: number | null;
      numberOfEpisodes: number | null;
      libraryStatus: LibraryStatus;
    }>;
    crew: Array<{
      tmdbId: number;
      mediaType: string;
      title: string;
      job: string | null;
      department: string | null;
      posterPath: string | null;
      releaseDate: string | null;
      voteAverage: number | null;
      voteCount: number | null;
      episodeCount: number | null;
      numberOfEpisodes: number | null;
      libraryStatus: LibraryStatus;
    }>;
  };
};

// The credits before `attachLibraryStatus`: each with the mark of its title, which
// that function reads and leaves out of the answer.
type MarkedCredits = {
  [list in keyof PersonResponse['credits']]: Array<PersonResponse['credits'][list][number] & { adult: boolean }>;
};

function dateToYmd(d: Date | null): string | null {
  if (!d) return null;
  return d.toISOString().substring(0, 10);
}

function fromDbRow(row: PersonRow): PersonResponse['person'] {
  return {
    tmdbPersonId: row.tmdbPersonId,
    name: row.name,
    originalName: row.originalName,
    biography: row.biography,
    knownForDepartment: row.knownForDept,
    gender: row.gender,
    birthday: dateToYmd(row.birthday),
    deathday: dateToYmd(row.deathday),
    placeOfBirth: row.placeOfBirth,
    profilePath: row.profilePath,
    // homepage is not stored on Person; surface as null for shape parity.
    homepage: null,
    popularity: row.popularity,
    alsoKnownAs: Array.isArray(row.alsoKnownAs)
      ? (row.alsoKnownAs as string[])
      : [],
    imdbId: row.imdbId,
  };
}

function fromTmdbDetails(details: TmdbPersonDetails): PersonResponse['person'] {
  return {
    tmdbPersonId: details.id,
    name: details.name,
    originalName: details.original_name ?? null,
    biography: details.biography ?? null,
    knownForDepartment: details.known_for_department ?? null,
    gender: details.gender ?? null,
    birthday: details.birthday ?? null,
    deathday: details.deathday ?? null,
    placeOfBirth: details.place_of_birth ?? null,
    profilePath: details.profile_path ?? null,
    homepage: details.homepage ?? null,
    popularity: details.popularity ?? null,
    alsoKnownAs: Array.isArray(details.also_known_as) ? details.also_known_as : [],
    imdbId: details.external_ids?.imdb_id ?? null,
  };
}

function fromDbCredits(rows: PersonCredit[]): MarkedCredits {
  // The cast predicate of lib/media-item-service.ts and lib/people-leaderboard.ts:
  // department 'Acting', or a character for older rows whose department is
  // still NULL (see scripts/maintenance/backfill-cast-department.ts).
  const cast = rows.filter((r) => r.department === 'Acting' || r.character != null);
  const crew = rows.filter((r) => !(r.department === 'Acting' || r.character != null));
  return {
    cast: cast.map((r) => ({
      adult: r.adult,
      tmdbId: r.mediaId,
      mediaType: r.mediaType,
      title: r.title ?? '',
      character: r.character,
      posterPath: r.posterPath,
      releaseDate: r.releaseDate ? r.releaseDate.toISOString().substring(0, 10) : null,
      voteAverage: r.voteAverage,
      voteCount: r.voteCount,
      episodeCount: r.episodeCount,
      // numberOfEpisodes lives on MediaItem, not PersonCredit — filled in
      // by attachLibraryStatus during the MediaItem JOIN. null here.
      numberOfEpisodes: null,
      libraryStatus: EMPTY_LIBRARY_STATUS,
    })),
    crew: crew.map((r) => ({
      adult: r.adult,
      tmdbId: r.mediaId,
      mediaType: r.mediaType,
      title: r.title ?? '',
      job: r.job,
      department: r.department,
      posterPath: r.posterPath,
      releaseDate: r.releaseDate ? r.releaseDate.toISOString().substring(0, 10) : null,
      voteAverage: r.voteAverage,
      voteCount: r.voteCount,
      episodeCount: r.episodeCount,
      numberOfEpisodes: null,
      libraryStatus: EMPTY_LIBRARY_STATUS,
    })),
  };
}

function formatCredits(credits: TmdbPersonCombinedCredits): MarkedCredits {
  // Apply the same relevance filter used at refresh-time so live TMDB fallback
  // responses are no noisier than the cached DB ones.
  const { cast, crew } = relevantCredits(credits);
  return {
    cast: cast
      .map((c) => ({
        adult: isMarkedAdult(c),
        tmdbId: c.id,
        mediaType: c.media_type,
        title: c.title ?? c.name ?? '',
        character: c.character ?? null,
        posterPath: c.poster_path ?? null,
        releaseDate: c.release_date ?? c.first_air_date ?? null,
        voteAverage: c.vote_average ?? null,
        voteCount: c.vote_count ?? null,
        episodeCount: typeof c.episode_count === 'number' ? c.episode_count : null,
        numberOfEpisodes: null,
        libraryStatus: EMPTY_LIBRARY_STATUS,
      })),
    crew: crew
      .map((c) => ({
        adult: isMarkedAdult(c),
        tmdbId: c.id,
        mediaType: c.media_type,
        title: c.title ?? c.name ?? '',
        job: c.job ?? null,
        department: c.department ?? null,
        posterPath: c.poster_path ?? null,
        releaseDate: c.release_date ?? c.first_air_date ?? null,
        voteAverage: c.vote_average ?? null,
        voteCount: c.vote_count ?? null,
        episodeCount: typeof c.episode_count === 'number' ? c.episode_count : null,
        numberOfEpisodes: null,
        libraryStatus: EMPTY_LIBRARY_STATUS,
      })),
  };
}

// Decorate credits with per-item user library status using exactly TWO bulk
// queries: one against MediaItem (by tmdbId), one against UserMedia (by id +
// mediaItemId). Returns a new credits object — never mutates the input.
// Works on adult and on deleted titles are left out here, after the credits were
// read: a query for the visible ones alone would make a person whose works are
// all hidden look like one whose filmography was never loaded.
async function attachLibraryStatus(
  credits: MarkedCredits,
  userId: string
): Promise<PersonResponse['credits']> {
  const allItems = [...credits.cast, ...credits.crew];
  if (allItems.length === 0) return { cast: [], crew: [] };

  // Filter by exact (mediaType, tmdbId) pairs: MediaItem is unique on the
  // pair, and TMDb's movie and tv id spaces overlap.
  const pairKeys = Array.from(
    new Set(allItems.map((c) => `${c.mediaType}:${c.tmdbId}`)),
  );
  const pairs = pairKeys.map((k) => {
    const sep = k.indexOf(':');
    return { mediaType: k.slice(0, sep), tmdbId: parseInt(k.slice(sep + 1), 10) };
  });

  const mediaItems = await prisma.mediaItem.findMany({
    where: { OR: pairs },
    // tmdbDeletedAt hides soft-deleted titles without another query;
    // numberOfEpisodes feeds the Known For ranking (ratio penalty for guest
    // TV roles).
    select: {
      id:               true,
      tmdbId:           true,
      mediaType:        true,
      tmdbDeletedAt:    true,
      adult:            true,
      numberOfEpisodes: true,
    },
  });

  const mediaItemByKey = new Map<string, { id: string; numberOfEpisodes: number | null }>();
  const hiddenKeys     = new Set<string>();
  for (const m of mediaItems) {
    const key = `${m.mediaType}:${m.tmdbId}`;
    if (m.tmdbDeletedAt || m.adult) {
      // Hidden from the filmography entirely, before any library-status work
      // (see DATABASE.md, "Soft-delete" and "Adult content").
      hiddenKeys.add(key);
      continue;
    }
    mediaItemByKey.set(key, { id: m.id, numberOfEpisodes: m.numberOfEpisodes });
  }

  const userMediaByMediaId = new Map<
    string,
    { id: string; inWatchList: boolean; inWishList: boolean }
  >();
  if (mediaItems.length > 0) {
    const userMedia = await prisma.userMedia.findMany({
      where: {
        userId,
        mediaItemId: { in: mediaItems.map((m) => m.id) },
      },
      select: {
        id: true,
        mediaItemId: true,
        inWatchList: true,
        inWishList: true,
      },
    });
    for (const um of userMedia) {
      userMediaByMediaId.set(um.mediaItemId, um);
    }
  }

  const lookup = (item: { tmdbId: number; mediaType: string }): LibraryStatus => {
    const mi = mediaItemByKey.get(`${item.mediaType}:${item.tmdbId}`);
    if (!mi) return EMPTY_LIBRARY_STATUS;
    const um = userMediaByMediaId.get(mi.id);
    // inLibrary follows the Nest page's filter (`inWishList: false`).
    // inWatchList does not decide where a title shows, so it is passed
    // through as a raw flag only.
    const hasUserMedia = !!um;
    return {
      mediaItemId: mi.id,
      userMediaId: um?.id ?? null,
      inLibrary: hasUserMedia && !um.inWishList,
      inWatchList: !!um?.inWatchList,
      inWishList: hasUserMedia && um.inWishList,
    };
  };

  // The row of the title decides, and without one the mark of the work.
  const isHidden = (item: { tmdbId: number; mediaType: string; adult: boolean }) => {
    const key = `${item.mediaType}:${item.tmdbId}`;
    return hiddenKeys.has(key) || (item.adult && !mediaItemByKey.has(key));
  };

  const numberOfEpisodesFor = (item: { tmdbId: number; mediaType: string }) =>
    mediaItemByKey.get(`${item.mediaType}:${item.tmdbId}`)?.numberOfEpisodes ?? null;

  return {
    cast: credits.cast.filter((c) => !isHidden(c)).map(({ adult, ...c }) => ({
      ...c,
      libraryStatus:    lookup(c),
      numberOfEpisodes: numberOfEpisodesFor(c),
    })),
    crew: credits.crew.filter((c) => !isHidden(c)).map(({ adult, ...c }) => ({
      ...c,
      libraryStatus:    lookup(c),
      numberOfEpisodes: numberOfEpisodesFor(c),
    })),
  };
}

/** What the database has of a person, for the counters: the details and the works count together. */
function storedStateOf(person: (PersonRow & { personCredits: PersonCredit[] }) | null) {
  if (!person?.detailsSyncedAt || !person.creditsSyncedAt || person.personCredits.length === 0) return 'missing';
  return person.tmdbDeletedAt || isDetailsStale(person) || isCreditsStale(person) ? 'expired' : 'stored';
}

export const GET = noStore(async function GET(_req: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { id } = await params;
  const tmdbPersonId = parseInt(id, 10);
  if (isNaN(tmdbPersonId) || tmdbPersonId <= 0) {
    return NextResponse.json({ error: 'Invalid person id' }, { status: 400 });
  }

  const beforeTmdb = tmdbActionLimit(userId);
  // Nobody waits for this one, so the answer from the database is sent also when
  // the request limit refuses it.
  const refreshInBackground = () => beforeTmdb().then(
    // Its failure is logged there.
    () => refreshPersonCache(tmdbPersonId).catch(() => false),
    (err: unknown) => {
      if (!(err instanceof TmdbRequestRefusedError)) {
        logError(`Refresh of person ${tmdbPersonId} not started`, err, 'Refresh of a person not started');
      }
      return false;
    },
  );
  // Whether TMDb renewed what this answer holds, once for each time it was needed.
  const renewals: Array<Promise<boolean>> = [];

  try {
    // Step 1 — DB lookup (load credits eagerly to avoid an extra query on the
    // common DB-fresh path).
    const cached = await prisma.person.findUnique({
      where: { tmdbPersonId },
      include: { personCredits: true },
    });

    countCacheRead('person', storedStateOf(cached));

    if (cached) {
      // Soft-deleted on TMDb: 404, the same as a person that does not exist.
      // A best-effort background refresh runs first, so a TMDb-side restore
      // recovers the row on the next request (refreshPersonCache clears
      // tmdbDeletedAt on a 200).
      if (cached.tmdbDeletedAt) {
        void refreshInBackground();
        return NextResponse.json({ error: 'Person not found' }, { status: 404 });
      }

      // Blocks on a refresh and reads the row again, so the response has fresh
      // details AND credits (written atomically). refreshPersonCache dedups
      // concurrent openings. If it failed (TMDB unavailable), the row keeps
      // what is stored. At most once in a request, and TMDb is not asked again
      // after it: it has just answered, or just failed.
      let row = cached;
      let refreshAwaited = false;
      const awaitRefresh = async () => {
        refreshAwaited = true;
        await beforeTmdb();
        const renewal = refreshPersonCache(tmdbPersonId);
        renewals.push(renewal);
        await renewal;
        const refreshed = await prisma.person.findUnique({
          where: { tmdbPersonId },
          include: { personCredits: true },
        });
        if (refreshed) row = refreshed;
      };

      // detailsSyncedAt === null marks a prefilled row without full details;
      // the bare row would show an empty biography.
      if (cached.detailsSyncedAt == null) await awaitRefresh();

      // Hidden (lib/adult-content.ts): 404, after TMDb was asked for the whole
      // filmography - an ordinary work in it makes the person visible. With
      // fresh credits what is stored is enough, or every opening would ask.
      let hidden = await isPersonHidden(row);
      if (hidden && !refreshAwaited && isCreditsStale(row)) {
        await awaitRefresh();
        hidden = await isPersonHidden(row);
      }
      // The date: the refresh above has just heard that there is no such person.
      if (hidden || row.tmdbDeletedAt) {
        return NextResponse.json({ error: 'Person not found' }, { status: 404 });
      }

      if (!refreshAwaited && isDetailsStale(row)) {
        // Aged but complete — keep lazy refresh: serve cached, refresh in bg.
        renewals.push(refreshInBackground());
      }

      const hasDbCredits = row.personCredits.length > 0;
      const creditsKnown = row.creditsSyncedAt != null;

      let credits: MarkedCredits;
      let incomplete = false;

      if (refreshAwaited || (creditsKnown && hasDbCredits)) {
        // Serve cached credits (per spec: aged-but-present → cache + bg refresh).
        credits = fromDbCredits(row.personCredits);
        // A date is missing only when the refresh above has failed.
        incomplete = !creditsKnown || row.detailsSyncedAt == null;
        if (!refreshAwaited && isCreditsStale(row)) {
          renewals.push(refreshInBackground());
        }
      } else {
        // The details are stored, the works are not (an import writes none).
        // Fetch live so the first open shows credits.
        await beforeTmdb();
        try {
          const live = await getPersonCombinedCredits(tmdbPersonId);
          assertFilmographyIsFor(tmdbPersonId, live);
          credits = formatCredits(live);
          void refreshInBackground();
        } catch (err) {
          // Only a 404 is an answer. After any other failure what is stored is
          // shown, and TMDb is not asked again.
          if (err instanceof TmdbHttpError && err.status === 404) throw err;
          logError(`Works of person ${tmdbPersonId} not loaded`, err, 'Works of a person not loaded');
          credits = fromDbCredits(row.personCredits);
          incomplete = true;
          renewals.push(Promise.resolve(false));
        }
      }

      const response: PersonResponse = {
        source: 'db',
        ...(incomplete && { incomplete }),
        person: fromDbRow(row),
        credits: await attachLibraryStatus(credits, userId),
      };
      void Promise.all(renewals).then((renewed) => {
        if (renewed.includes(false)) countCacheRead('person', 'old_served');
      });
      return NextResponse.json(response);
    }

    // Step 2 — TMDB fallback (no auto-save; explicit import is required)
    await beforeTmdb();
    const [details, credits] = await Promise.all([
      getPersonDetails(tmdbPersonId),
      getPersonCombinedCredits(tmdbPersonId),
    ]);
    // Both, before the marks are looked at: another person's answer would show
    // or hide this one.
    assertAnswerIsFor('person', tmdbPersonId, details);
    assertFilmographyIsFor(tmdbPersonId, credits);
    if (await isHiddenByTmdb(isMarkedAdult(details), credits)) {
      return NextResponse.json({ error: 'Person not found' }, { status: 404 });
    }

    const response: PersonResponse = {
      source: 'tmdb',
      person: fromTmdbDetails(details),
      credits: await attachLibraryStatus(formatCredits(credits), userId),
    };
    return NextResponse.json(response);
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    // TMDb 404 on the Step-2 fallback (person neither in our DB nor on TMDb)
    // -> 404, not 502, so monitoring can tell "no such person" from an
    // upstream failure. Same as app/api/media/[mediaType]/[tmdbId]/route.ts.
    if (error instanceof TmdbHttpError && error.status === 404) {
      return NextResponse.json(
        { error: `Person ${tmdbPersonId} not found on TMDb` },
        { status: 404 },
      );
    }
    logError(`Failed to fetch person ${tmdbPersonId}`, error, 'Failed to fetch a person');
    return NextResponse.json({ error: 'Failed to fetch person' }, { status: 502 });
  }
});
