// Prints the text of LANDING_IMAGES: where TMDB keeps the images of the home page and the
// sign-in page (lib/landing-images.ts), as the catalogue of the database knows it. Reads
// the catalogue only and writes nothing.
//
// Usage:
//   npx tsx scripts/landing-images.ts          # the text on the screen
//   npx tsx scripts/landing-images.ts | clip   # the text in the clipboard (Windows)
//
// Where the text goes and when it is renewed: docs/project-context/FEATURES.md, "The images
// of the home page and the sign-in page". Never into a file that Git tracks.
//
// When the catalogue lacks an image, has read it from TMDB too long ago, or TMDB does not have
// it any more, the script says which, prints no text and ends with 1: a shorter text would take
// the place of one that is whole, and an old one may not be kept.

import 'dotenv/config';
import { createPrismaClient } from '@/lib/create-prisma-client';
import { LANDING_IMAGE_NAMES } from '../lib/landing-images';
import { buildPosterUrl } from '../lib/tmdb-image';

const DAY_MS = 24 * 60 * 60 * 1000;
/** TMDB allows to keep its data for six months (docs/project-context/DATABASE.md, "Cache TTL policy"). */
const KEPT_FOR_DAYS = 180;

type Row = { of: string; poster: string | null; backdrop: string | null; readAt: Date };

async function readCatalogue(): Promise<Map<string, Row>> {
  const idsOf = (kind: string) => [...new Set(LANDING_IMAGE_NAMES.flatMap((name) => {
    const [of = ''] = name.split(' ');
    return of.startsWith(`${kind}:`) ? [Number(of.slice(kind.length + 1))] : [];
  }))];
  const prisma = createPrismaClient({ log: ['error'] });
  try {
    const [titles, collections, people] = await Promise.all([
      prisma.mediaItem.findMany({
        where:  { OR: ['movie', 'tv'].map((mediaType) => ({ mediaType, tmdbId: { in: idsOf(mediaType) } })) },
        select: { mediaType: true, tmdbId: true, posterPath: true, backdropPath: true, tmdbSyncedAt: true, createdAt: true },
      }),
      prisma.movieCollection.findMany({
        where:  { id: { in: idsOf('collection') } },
        select: { id: true, posterPath: true, backdropPath: true, syncedAt: true },
      }),
      prisma.person.findMany({
        where:  { tmdbPersonId: { in: idsOf('person') } },
        select: { tmdbPersonId: true, profilePath: true, detailsSyncedAt: true, createdAt: true },
      }),
    ]);
    const rows: Row[] = [
      ...titles.map((t) => ({ of: `${t.mediaType}:${t.tmdbId}`, poster: t.posterPath, backdrop: t.backdropPath, readAt: t.tmdbSyncedAt ?? t.createdAt })),
      ...collections.map((c) => ({ of: `collection:${c.id}`, poster: c.posterPath, backdrop: c.backdropPath, readAt: c.syncedAt })),
      ...people.map((p) => ({ of: `person:${p.tmdbPersonId}`, poster: p.profilePath, backdrop: null, readAt: p.detailsSyncedAt ?? p.createdAt })),
    ];
    return new Map(rows.map((row) => [row.of, row]));
  } finally {
    await prisma.$disconnect();
  }
}

const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const keptUntil = (readAt: Date) => readAt.getTime() + KEPT_FOR_DAYS * DAY_MS;

/** Null when TMDB has the image, otherwise what it answered. */
async function askTmdb(path: string): Promise<string | null> {
  try {
    const answer = await fetch(buildPosterUrl(path, 'w92') ?? '', { method: 'HEAD', signal: AbortSignal.timeout(20_000) });
    return answer.ok ? null : `TMDB answers ${answer.status}`;
  } catch (err) {
    return `TMDB could not be asked (${err instanceof Error ? err.message : String(err)})`;
  }
}

async function main(): Promise<void> {
  const rows = await readCatalogue();
  const found = await Promise.all(LANDING_IMAGE_NAMES.map(async (name) => {
    const [of = '', kind] = name.split(' ');
    const row = rows.get(of);
    const path = kind === 'backdrop' ? row?.backdrop : row?.poster;
    if (!row || !path) return { name, problem: 'not in the catalogue' };
    const { readAt } = row;
    if (Date.now() > keptUntil(readAt)) return { name, problem: `read from TMDB on ${day(readAt.getTime())}, more than ${KEPT_FOR_DAYS} days ago` };
    return { name, path, readAt, problem: await askTmdb(path) };
  }));

  const problems = found.filter(({ problem }) => problem !== null);
  if (problems.length > 0) {
    for (const { name, problem } of problems) console.error(`${name}: ${problem}`);
    console.error(`No text: ${problems.length} of ${found.length} images are missing or too old. Refresh these titles in the catalogue, or take them off the lists in lib/landing-images.ts.`);
    process.exitCode = 1;
    return;
  }

  console.log(found.map(({ name, path = '' }) => `${name} ${path.replace(/^\//, '')}`).join('\n'));
  const oldest = new Date(Math.min(...found.map(({ readAt }) => readAt?.getTime() ?? 0)));
  console.error(`${found.length} images. The oldest was read from TMDB on ${day(oldest.getTime())}: renew the text by ${day(keptUntil(oldest))}.`);
}

main().catch((err: unknown) => {
  console.error('[landing-images] the catalogue could not be read:', err);
  process.exitCode = 1;
});
