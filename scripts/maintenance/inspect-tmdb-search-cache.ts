// Inspects or deletes one `TmdbSearchCache` row. Bulk import caches
// `findTmdbMovieMatch` results, no-match included, under
// `movie:{normalizedTitle}:{year}` for 14 days (no match) / 90 days (match), so a
// transient TMDB glitch shows NO MATCH for that title until the row expires.
//
// Usage (read-only unless --delete):
//   npx tsx scripts/maintenance/inspect-tmdb-search-cache.ts --title "Inception" --year 2010 [--delete]

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../../lib/create-prisma-client';
import { buildMovieSearchCacheKey } from '@/lib/media-item-service';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

interface Args {
  title: string;
  year: number;
  delete: boolean;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  let title: string | null = null;
  let year: number | null = null;
  let del = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--title') title = argv[++i];
    else if (a.startsWith('--title=')) title = a.slice('--title='.length);
    else if (a === '--year') year = parseInt(argv[++i], 10);
    else if (a.startsWith('--year=')) year = parseInt(a.slice('--year='.length), 10);
    else if (a === '--delete') del = true;
  }

  if (!title || year == null || Number.isNaN(year)) {
    console.error('Usage: --title "<title>" --year <YYYY> [--delete]');
    process.exit(2);
  }
  return { title, year, delete: del };
}

async function main(): Promise<void> {
  const args = parseArgs();
  const cacheKey = buildMovieSearchCacheKey(args.title, args.year);
  console.log(`cacheKey = ${cacheKey}`);

  const row = await prisma.tmdbSearchCache.findUnique({ where: { cacheKey } });
  if (!row) {
    console.log('No cache row for this key.');
    return;
  }

  const fresh = row.expiresAt.getTime() > Date.now();
  console.log({
    status: row.status,
    fresh,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    resultJson: row.resultJson,
  });

  if (args.delete) {
    await prisma.tmdbSearchCache.delete({ where: { cacheKey } });
    console.log('Deleted.');
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
