import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { searchPerson } from '@/lib/tmdb';
import { normalizeSearchText } from '@/lib/search-normalization';

// Hybrid search: the local Person catalog first, TMDB if nothing matches.
// TMDB results are not imported; the caller must POST /api/people/import.
//
// Matching ignores diacritics and runs in JS over a slim candidate set
// ordered by popularity: Postgres `mode: 'insensitive'` does not strip
// accents ("Leon" never finds "Léon"). Fine at ~2k Person rows; at tens of
// thousands the answer is the `unaccent` extension plus a functional index.
export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return NextResponse.json({ source: 'db', results: [] });
    }

    // Step 1 - candidates, then the JS filter. Soft-deleted persons
    // (`tmdbDeletedAt`, set on a TMDb 404) are excluded: no dead-end clicks.
    const candidates = await prisma.person.findMany({
      where:  { tmdbDeletedAt: null },
      select: {
        id: true,
        tmdbPersonId: true,
        name: true,
        profilePath: true,
        knownForDept: true,
      },
      orderBy: [{ popularity: 'desc' }, { name: 'asc' }],
    });

    const needle = normalizeSearchText(query);
    const local = needle.length === 0
      ? []
      : candidates
          .filter((p) => normalizeSearchText(p.name).includes(needle))
          .slice(0, 20);

    if (local.length > 0) {
      return NextResponse.json({ source: 'db', results: local });
    }

    // Step 2 — TMDB fallback (no auto-import)
    const data = await searchPerson(query);
    const tmdbResults = (data?.results ?? [])
      .filter((p: any) => p && typeof p.id === 'number' && typeof p.name === 'string')
      .slice(0, 20)
      .map((p: any) => ({
        tmdbPersonId: p.id as number,
        name: p.name as string,
        profilePath: (p.profile_path as string | null) ?? null,
        knownForDept: (p.known_for_department as string | null) ?? null,
      }));

    return NextResponse.json({ source: 'tmdb', results: tmdbResults });
  } catch (error) {
    console.error('People search failed:', error);
    return NextResponse.json({ error: 'Failed to search people' }, { status: 502 });
  }
}
