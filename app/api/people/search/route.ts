import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { searchLocalPeople } from '@/lib/people-search';
import { searchPerson } from '@/lib/tmdb';

// Hybrid search: the local Person catalog first, TMDB if nothing matches.
// TMDB results are not imported; the caller must POST /api/people/import.
export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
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

    const data = await searchPerson(query);
    const tmdbResults = (data?.results ?? [])
      .filter((p) => p && typeof p.id === 'number' && typeof p.name === 'string')
      .slice(0, 20)
      .map((p) => ({
        tmdbPersonId: p.id,
        name: p.name,
        profilePath: p.profile_path ?? null,
        knownForDept: p.known_for_department ?? null,
      }));

    return NextResponse.json({ source: 'tmdb', results: tmdbResults });
  } catch (error) {
    console.error('People search failed:', error);
    return NextResponse.json({ error: 'Failed to search people' }, { status: 502 });
  }
}
