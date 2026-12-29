import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import { getPersonDetails, getPersonCombinedCredits } from '@/lib/tmdb';
import { assertAnswerIsFor, assertHasName } from '@/lib/tmdb-answer';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';

function parseTmdbDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return isNaN(d.getTime()) ? null : d;
}

// Idempotent import: an existing Person is returned without a TMDB call.
// Credits are fetched only to confirm they exist upstream (none are stored
// here); creditsSyncedAt is stamped now.
export async function POST(request: Request) {
  if (!(await getSessionUserId())) {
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

    // Step 1 - early return if cached and live. A soft-deleted row (TMDb
    // answered 404 earlier) falls through to a fresh fetch, so a TMDb-side
    // restore recovers it via the upsert below.
    const existing = await prisma.person.findUnique({
      where: { tmdbPersonId },
      omit:  { searchName: true },
    });
    if (existing && !existing.tmdbDeletedAt) {
      return NextResponse.json({ person: existing });
    }

    // Step 2 — TMDB
    const [details] = await Promise.all([
      getPersonDetails(tmdbPersonId),
      getPersonCombinedCredits(tmdbPersonId),
    ]);
    assertAnswerIsFor('person', tmdbPersonId, details);
    assertHasName('person', tmdbPersonId, details.name);

    // Step 3 — insert. Use upsert to absorb the race where a parallel request
    // inserted the row between Step 1 and Step 3, AND to clear any prior
    // tmdbDeletedAt when this is a recovery path for a previously soft-deleted
    // row.
    const now = new Date();
    const person = await prisma.person.upsert({
      where: { tmdbPersonId },
      omit:  { searchName: true },
      update: { tmdbDeletedAt: null },
      create: {
        tmdbPersonId: details.id,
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
        creditsSyncedAt: now,
      },
    });

    return NextResponse.json({ person }, { status: 201 });
  } catch (error) {
    logError('Person import failed', error);
    return NextResponse.json({ error: 'Failed to import person' }, { status: 502 });
  }
}
