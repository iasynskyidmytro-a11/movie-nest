import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { PEOPLE_QUERY_MAX } from '@/lib/people-query';
import { searchTmdbPeople } from '@/lib/people-search';
import { tmdbActionLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

export async function POST(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return NextResponse.json({ results: [] });
    }
    if (query.length > PEOPLE_QUERY_MAX) {
      return NextResponse.json({ error: `The query is too long - at most ${PEOPLE_QUERY_MAX} characters` }, { status: 400 });
    }

    await tmdbActionLimit(userId)();
    const results = (await searchTmdbPeople(query)).map((p) => ({
      tmdbPersonId: p.id,
      name: p.name,
      profilePath: p.profile_path ?? null,
      knownForDepartment: p.known_for_department ?? null,
      popularity: p.popularity ?? null,
      knownFor: p.known_for
        .slice(0, 3)
        .map((k) => ({
          tmdbId: k.id,
          mediaType: k.media_type,
          title: k.title ?? k.name ?? '',
          year:
            (k.release_date ?? k.first_air_date ?? '')
              .toString()
              .substring(0, 4) || null,
        })),
    }));

    return NextResponse.json({ results });
  } catch (error) {
    if (error instanceof TmdbRequestRefusedError) return error.response;
    logError('TMDB person search failed', error);
    return NextResponse.json({ error: 'Failed to search TMDB' }, { status: 502 });
  }
}
