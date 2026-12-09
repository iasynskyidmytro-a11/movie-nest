import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { searchPerson } from '@/lib/tmdb';

export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return NextResponse.json({ results: [] });
    }

    const data = await searchPerson(query);
    const results = (data?.results ?? [])
      .filter((p: any) => p && typeof p.id === 'number' && typeof p.name === 'string')
      .slice(0, 20)
      .map((p: any) => ({
        tmdbPersonId: p.id as number,
        name: p.name as string,
        profilePath: (p.profile_path as string | null) ?? null,
        knownForDepartment: (p.known_for_department as string | null) ?? null,
        popularity: (p.popularity as number | null) ?? null,
        knownFor: (Array.isArray(p.known_for) ? p.known_for : [])
          .slice(0, 3)
          .map((k: any) => ({
            tmdbId: k.id as number,
            mediaType: k.media_type as string,
            title: (k.title ?? k.name ?? '') as string,
            year:
              (k.release_date ?? k.first_air_date ?? '')
                .toString()
                .substring(0, 4) || null,
          })),
      }));

    return NextResponse.json({ results });
  } catch (error) {
    console.error('TMDB person search failed:', error);
    return NextResponse.json({ error: 'Failed to search TMDB' }, { status: 502 });
  }
}
