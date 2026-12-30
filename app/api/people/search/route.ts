import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { searchLocalPeople, searchTmdbPeople } from '@/lib/people-search';

// Hybrid search: the local Person catalog first, TMDB if nothing matches.
// TMDB results are not imported; the caller must POST /api/people/import.
export async function POST(request: Request) {
  if (!(await getSessionUserId())) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return NextResponse.json({ source: 'db', results: [] });
    }

    const local = await searchLocalPeople(query);
    if (local.length > 0) {
      return NextResponse.json({ source: 'db', results: local });
    }

    const tmdbResults = (await searchTmdbPeople(query)).map((p) => ({
      tmdbPersonId: p.id,
      name: p.name,
      profilePath: p.profile_path ?? null,
      knownForDept: p.known_for_department ?? null,
    }));

    return NextResponse.json({ source: 'tmdb', results: tmdbResults });
  } catch (error) {
    logError('People search failed', error);
    return NextResponse.json({ error: 'Failed to search people' }, { status: 502 });
  }
}
