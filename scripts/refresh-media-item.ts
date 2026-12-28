// Force-refreshes one MediaItem from TMDb, keeping only its `title`, and prints
// a before/after diff of every changed field. The target is an IMDb id
// (resolved through MediaItem.imdbId, no API call) or a TMDb id + mediaType.
// Exits 0 on success, 1 on any failure. Needs DATABASE_URL + TMDB_API_TOKEN in
// .env.local (or .env).
//
// Usage:
//   npm run refresh:media-item -- tt0088635
//   npx tsx scripts/refresh-media-item.ts 79585 movie

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { prisma } from '@/lib/prisma';
import { refreshMediaItem, type MediaTypeKey } from '@/lib/media-item-service';
import { runTmdbInBackground } from '@/lib/tmdb';

type Resolved = { tmdbId: number; mediaType: MediaTypeKey };

async function resolveTarget(idArg: string, mediaTypeArg: string | undefined): Promise<Resolved> {
  if (idArg.startsWith('tt')) {
    const row = await prisma.mediaItem.findFirst({
      where:  { imdbId: idArg },
      select: { tmdbId: true, mediaType: true, title: true },
    });
    if (!row) throw new Error(`No MediaItem found with imdbId=${idArg}`);
    console.log(`Resolved imdbId=${idArg} → tmdbId=${row.tmdbId} mediaType=${row.mediaType}`);
    console.log(`  title: "${row.title}"`);
    return { tmdbId: row.tmdbId, mediaType: row.mediaType as MediaTypeKey };
  }
  const numeric = Number.parseInt(idArg, 10);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error(`Invalid id "${idArg}". Expected IMDb id (tt...) or positive integer TMDb id.`);
  }
  if (mediaTypeArg !== 'movie' && mediaTypeArg !== 'tv') {
    throw new Error(`mediaType required when passing a TMDb id. Got: ${mediaTypeArg ?? '(missing)'}`);
  }
  return { tmdbId: numeric, mediaType: mediaTypeArg };
}

function serialize(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function truncate(s: string, n = 120): string {
  return s.length > n ? s.substring(0, n) + '…' : s;
}

const DIFF_FIELDS = [
  'imdbId',
  'originalTitle',
  'overview',
  'releaseDate',
  'posterPath',
  'backdropPath',
  'tmdbRating',
  'tmdbVoteCount',
  'runtime',
  'genre',
  'director',
  'writer',
  'actors',
  'country',
  'originalLanguage',
  'tagline',
  'productionCompanies',
  'budget',
  'revenue',
  'numberOfSeasons',
  'numberOfEpisodes',
  'episodeRunTime',
  'trailerSite',
  'trailerKey',
  'trailerType',
  'trailerName',
  'trailerOfficial',
  'trailerPublishedAt',
  'tmdbSyncedAt',
] as const;

async function main() {
  const idArg = process.argv[2];
  const mtArg = process.argv[3];
  if (!idArg) {
    console.error('Usage: npx tsx scripts/refresh-media-item.ts <imdbId|tmdbId> [movie|tv]');
    process.exit(1);
  }

  const { tmdbId, mediaType } = await resolveTarget(idArg, mtArg);

  const before = await prisma.mediaItem.findUnique({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
  });
  if (!before) throw new Error(`MediaItem ${mediaType}/${tmdbId} not in DB`);

  console.log('');
  console.log(`Refreshing ${mediaType}/${tmdbId} from TMDb (preserving only \`title\`)…`);
  const result = await refreshMediaItem(tmdbId, mediaType);
  if (result === 'not_found') {
    throw new Error('Lost row between snapshot and update — aborting');
  }

  const after = await prisma.mediaItem.findUnique({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
  });
  if (!after) throw new Error('Row missing after update — aborting');

  console.log('');
  console.log('─── Diff ─────────────────────────────────────────────────────');
  let changedCount = 0;
  for (const f of DIFF_FIELDS) {
    const b = serialize(before[f]);
    const a = serialize(after[f]);
    if (b !== a) {
      changedCount++;
      console.log(`  ${f}:`);
      console.log(`    before: ${truncate(b)}`);
      console.log(`    after:  ${truncate(a)}`);
    }
  }
  if (changedCount === 0) {
    console.log('  (no fields changed — TMDb returned identical data)');
  }
  console.log('─────────────────────────────────────────────────────────────');
  console.log('');
  console.log(`title (preserved): "${after.title}"`);
  if (before.title !== after.title) {
    console.log('⚠️  WARNING: title changed despite preservation — investigate.');
    process.exit(1);
  }
  console.log(`✅ Done. ${changedCount} field(s) updated.`);
}

runTmdbInBackground(main)
  .catch((err: unknown) => {
    console.error('ERROR:', err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
