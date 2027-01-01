import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { PEOPLE_QUERY_MAX } from '@/lib/people-query';
import { searchLocalPeople, searchTmdbPeople } from '@/lib/people-search';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

// Hybrid search: the local Person catalog first, TMDB if nothing matches.
// TMDB results are not imported; the caller must POST /api/people/import.
export async function POST(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return NextResponse.json({ source: 'db', results: [] });
    }
    if (query.length > PEOPLE_QUERY_MAX) {
      return NextResponse.json({ error: `The query is too long - at most ${PEOPLE_QUERY_MAX} characters` }, { status: 400 });
    }

    const local = await searchLocalPeople(query);
    if (local.length > 0) {
      return NextResponse.json({ source: 'db', results: local });
    }

    await tmdbActionLimit(userId)();
    const tmdbResults = (await searchTmdbPeople(query)).map((p) => ({
      tmdbPersonId: p.id,
      name: p.name,
      profilePath: p.profile_path ?? null,
      knownForDept: p.known_for_department ?? null,
    }));

    return NextResponse.json({ source: 'tmdb', results: tmdbResults });
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    logError('People search failed', error);
    return NextResponse.json({ error: 'Failed to search people' }, { status: 502 });
  }
}
