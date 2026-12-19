import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  getPersonDetails,
  getPersonCombinedCredits,
  TmdbHttpError,
} from '@/lib/tmdb';
import {
  isDetailsStale,
  isCreditsStale,
  refreshPersonCache,
  isRelevantCredit,
} from '@/lib/person-cache';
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

function fromDbCredits(rows: PersonCredit[]): PersonResponse['credits'] {
  // The cast predicate of lib/media-item-service.ts and lib/people-leaderboard.ts:
  // department 'Acting', or a character for older rows whose department is
  // still NULL (see scripts/maintenance/backfill-cast-department.ts).
  const cast = rows.filter((r) => r.department === 'Acting' || r.character != null);
  const crew = rows.filter((r) => !(r.department === 'Acting' || r.character != null));
  return {
    cast: cast.map((r) => ({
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

function formatCredits(credits: TmdbPersonCombinedCredits): PersonResponse['credits'] {
  // Apply the same relevance filter used at refresh-time so live TMDB fallback
  // responses are no noisier than the cached DB ones.
  const rawCast = Array.isArray(credits?.cast) ? credits.cast : [];
  const rawCrew = Array.isArray(credits?.crew) ? credits.crew : [];
  return {
    cast: rawCast
      .filter((c) => isRelevantCredit(c, 'cast'))
      .map((c) => ({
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
    crew: rawCrew
      .filter((c) => isRelevantCredit(c, 'crew'))
      .map((c) => ({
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
async function attachLibraryStatus(
  credits: PersonResponse['credits'],
  userId: string
): Promise<PersonResponse['credits']> {
  const allItems = [...credits.cast, ...credits.crew];
  if (allItems.length === 0) return credits;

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
      numberOfEpisodes: true,
    },
  });

  const mediaItemByKey = new Map<string, { id: string; numberOfEpisodes: number | null }>();
  const deletedKeys    = new Set<string>();
  for (const m of mediaItems) {
    const key = `${m.mediaType}:${m.tmdbId}`;
    if (m.tmdbDeletedAt) {
      // Soft-deleted on TMDb: hidden from the filmography entirely, before
      // any library-status work (see DATABASE.md, "Soft-delete").
      deletedKeys.add(key);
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

  // Drop credits whose MediaItem is soft-deleted.
  const isDeleted = (item: { tmdbId: number; mediaType: string }) =>
    deletedKeys.has(`${item.mediaType}:${item.tmdbId}`);

  const numberOfEpisodesFor = (item: { tmdbId: number; mediaType: string }) =>
    mediaItemByKey.get(`${item.mediaType}:${item.tmdbId}`)?.numberOfEpisodes ?? null;

  return {
    cast: credits.cast.filter((c) => !isDeleted(c)).map((c) => ({
      ...c,
      libraryStatus:    lookup(c),
      numberOfEpisodes: numberOfEpisodesFor(c),
    })),
    crew: credits.crew.filter((c) => !isDeleted(c)).map((c) => ({
      ...c,
      libraryStatus:    lookup(c),
      numberOfEpisodes: numberOfEpisodesFor(c),
    })),
  };
}

export const GET = noStore(async function GET(_req: Request, { params }: Params) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { id } = await params;
  const tmdbPersonId = parseInt(id, 10);
  if (isNaN(tmdbPersonId) || tmdbPersonId <= 0) {
    return NextResponse.json({ error: 'Invalid person id' }, { status: 400 });
  }

  try {
    // Step 1 — DB lookup (load credits eagerly to avoid an extra query on the
    // common DB-fresh path).
    const cached = await prisma.person.findUnique({
      where: { tmdbPersonId },
      include: { personCredits: true },
    });

    if (cached) {
      // Soft-deleted on TMDb: 404, the same as a person that does not exist.
      // A best-effort background refresh runs first, so a TMDb-side restore
      // recovers the row on the next request (refreshPersonCache clears
      // tmdbDeletedAt on a 200).
      if (cached.tmdbDeletedAt) {
        void refreshPersonCache(tmdbPersonId);
        return NextResponse.json({ error: 'Person not found' }, { status: 404 });
      }

      // detailsSyncedAt === null marks a prefilled row without full details;
      // the bare row would show an empty biography. Block on the refresh and
      // re-read, so the response has fresh details AND credits (written
      // atomically). refreshPersonCache dedups concurrent first opens.
      let row = cached;
      const detailsNeverSynced = cached.detailsSyncedAt == null;

      if (detailsNeverSynced) {
        await refreshPersonCache(tmdbPersonId);
        const refreshed = await prisma.person.findUnique({
          where: { tmdbPersonId },
          include: { personCredits: true },
        });
        if (refreshed) row = refreshed;
        // If refresh failed (TMDB unavailable), row keeps the bare data —
        // credits branch below will live-fetch as best-effort fallback.
      } else if (isDetailsStale(cached)) {
        // Aged but complete — keep lazy refresh: serve cached, refresh in bg.
        void refreshPersonCache(tmdbPersonId);
      }

      const hasDbCredits = row.personCredits.length > 0;
      const creditsKnown = row.creditsSyncedAt != null;

      let credits: PersonResponse['credits'];

      if (creditsKnown && hasDbCredits) {
        // Serve cached credits (per spec: aged-but-present → cache + bg refresh).
        credits = fromDbCredits(row.personCredits);
        if (isCreditsStale(row)) {
          void refreshPersonCache(tmdbPersonId);
        }
      } else {
        // No stored credits: the prefill wrote only Person, or the refresh
        // above just failed. Fetch live so the first open shows credits. No
        // background refresh if one was already awaited in this request, so
        // an upstream that just refused us is not hit again.
        credits = formatCredits(await getPersonCombinedCredits(tmdbPersonId));
        if (!detailsNeverSynced) {
          void refreshPersonCache(tmdbPersonId);
        }
      }

      const response: PersonResponse = {
        source: 'db',
        person: fromDbRow(row),
        credits: await attachLibraryStatus(credits, session.user.id),
      };
      return NextResponse.json(response);
    }

    // Step 2 — TMDB fallback (no auto-save; explicit import is required)
    const [details, credits] = await Promise.all([
      getPersonDetails(tmdbPersonId),
      getPersonCombinedCredits(tmdbPersonId),
    ]);

    const response: PersonResponse = {
      source: 'tmdb',
      person: fromTmdbDetails(details),
      credits: await attachLibraryStatus(formatCredits(credits), session.user.id),
    };
    return NextResponse.json(response);
  } catch (error) {
    // TMDb 404 on the Step-2 fallback (person neither in our DB nor on TMDb)
    // -> 404, not 502, so monitoring can tell "no such person" from an
    // upstream failure. Same as app/api/media/[mediaType]/[tmdbId]/route.ts.
    if (error instanceof TmdbHttpError && error.status === 404) {
      return NextResponse.json(
        { error: `Person ${tmdbPersonId} not found on TMDb` },
        { status: 404 },
      );
    }
    console.error(`Failed to fetch person ${tmdbPersonId}:`, error);
    return NextResponse.json({ error: 'Failed to fetch person' }, { status: 502 });
  }
});
