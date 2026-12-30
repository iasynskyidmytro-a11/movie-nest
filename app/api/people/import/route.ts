import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { adultMark, isPersonHidden } from '@/lib/adult-content';
import { logError } from '@/lib/log-error';
import { assertFilmographyIsFor, isCreditsStale, isHiddenByTmdb, refreshPersonCache } from '@/lib/person-cache';
import { prisma } from '@/lib/prisma';
import { getPersonDetails, getPersonCombinedCredits } from '@/lib/tmdb';
import { assertAnswerIsFor, assertHasName } from '@/lib/tmdb-answer';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';

function parseTmdbDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return isNaN(d.getTime()) ? null : d;
}

const findStored = (tmdbPersonId: number) => prisma.person.findUnique({
  where: { tmdbPersonId },
  omit:  { searchName: true },
});

const notFound = () => NextResponse.json({ error: 'Person not found' }, { status: 404 });

// Idempotent import: an existing Person is returned without a TMDB call, unless
// it is hidden and its filmography may not be the whole one.
// Credits are fetched to confirm they exist upstream and, for a person flagged
// as adult, to find an ordinary work: without one nothing is stored and the
// answer is 404 (lib/adult-content.ts). None are stored here. creditsSyncedAt is
// stamped now, but not for a flagged person: with a fresh date and no stored
// work they would be hidden until the date is stale. So the first opening of
// the page loads the works.
export async function POST(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSameOrigin(request)) return forbiddenResponse();

  try {
    const body = (await request.json().catch(() => null)) as { tmdbPersonId?: unknown } | null;
    const tmdbPersonId =
      typeof body?.tmdbPersonId === 'number' ? body.tmdbPersonId : NaN;
    if (!Number.isInteger(tmdbPersonId) || tmdbPersonId <= 0) {
      return NextResponse.json({ error: 'Invalid tmdbPersonId' }, { status: 400 });
    }

    const beforeTmdb = tmdbActionLimit(userId);
    // Step 1 - early return if cached and live. A soft-deleted row (TMDb
    // answered 404 earlier) falls through to a fresh fetch, so a TMDb-side
    // restore recovers it via the upsert below.
    let existing = await findStored(tmdbPersonId);
    if (existing && !existing.tmdbDeletedAt) {
      if (await isPersonHidden(existing)) {
        if (!isCreditsStale(existing)) return notFound();
        await beforeTmdb();
        await refreshPersonCache(tmdbPersonId);
        existing = await findStored(tmdbPersonId);
        if (!existing || existing.tmdbDeletedAt || await isPersonHidden(existing)) return notFound();
      }
      const { adult, ...person } = existing;
      return NextResponse.json({ person });
    }

    // Step 2 — TMDB
    await beforeTmdb();
    const [details, credits] = await Promise.all([
      getPersonDetails(tmdbPersonId),
      getPersonCombinedCredits(tmdbPersonId),
    ]);
    assertAnswerIsFor('person', tmdbPersonId, details);
    assertHasName('person', tmdbPersonId, details.name);
    assertFilmographyIsFor(tmdbPersonId, credits);
    // An answer without the flag leaves the one of a row that was deleted.
    const flagged = adultMark(details).adult ?? existing?.adult ?? false;
    if (await isHiddenByTmdb(flagged, credits)) return notFound();

    // Step 3 — insert. Use upsert to absorb the race where a parallel request
    // inserted the row between Step 1 and Step 3, AND to clear any prior
    // tmdbDeletedAt when this is a recovery path for a previously soft-deleted
    // row.
    const now = new Date();
    const person = await prisma.person.upsert({
      where: { tmdbPersonId },
      omit:  { searchName: true, adult: true },
      update: { tmdbDeletedAt: null, ...adultMark(details), ...(flagged && { creditsSyncedAt: null }) },
      create: {
        tmdbPersonId: details.id,
        ...adultMark(details),
        name: details.name,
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
        creditsSyncedAt: flagged ? null : now,
      },
    });

    return NextResponse.json({ person }, { status: 201 });
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    logError('Person import failed', error);
    return NextResponse.json({ error: 'Failed to import person' }, { status: 502 });
  }
}
