// Runtime smoke-test for the preview endpoint contract.
// Exercises getOrCreateMediaItem + formatMediaItem against a real DB row and
// asserts the response shape matches MovieFromSearch + the user-stub fields.
import 'dotenv/config';
import { createPrismaClient } from '../lib/create-prisma-client';
import { formatMediaItem, getOrCreateMediaItem } from '../lib/media-item-service';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

async function main() {
  let ok = 0, fail = 0;
  const pass = (m: string) => { console.log(`  PASS — ${m}`); ok++; };
  const bad  = (m: string) => { console.log(`  FAIL — ${m}`); fail++; };

  // Pick any cached MediaItem to drive the test deterministically (no TMDb hits).
  const seed = await prisma.mediaItem.findFirst({
    where: { posterPath: { not: null }, releaseDate: { not: null } },
    orderBy: { createdAt: 'asc' },
  });
  if (!seed) {
    console.log('No MediaItem rows in DB — skipping (run after seeding).');
    process.exit(0);
  }
  console.log(`Seed: tmdbId=${seed.tmdbId} mediaType=${seed.mediaType} title="${seed.title}"`);

  console.log('\n=== 1. getOrCreateMediaItem returns the cached row ===');
  const umBefore = await prisma.userMedia.count();
  const got = await getOrCreateMediaItem(seed.tmdbId, seed.mediaType as 'movie' | 'tv');
  got.id === seed.id ? pass('cached row returned') : bad(`got id=${got.id}, expected ${seed.id}`);

  console.log('\n=== 2. UserMedia count unchanged ===');
  const umAfter = await prisma.userMedia.count();
  umAfter === umBefore
    ? pass(`UserMedia count unchanged (${umAfter})`)
    : bad(`UserMedia drift ${umBefore} -> ${umAfter}`);

  console.log('\n=== 3. formatMediaItem shape ===');
  const formatted = formatMediaItem(got);

  // Required MovieFromSearch fields
  const requiredString = ['id', 'title'] as const;
  const requiredBool = ['inWatchList', 'inWishList'] as const;
  const optionalAllowedNullable = [
    'tmdbId', 'imdbId', 'mediaType', 'originalTitle', 'overview', 'releaseDate',
    'posterPath', 'backdropPath', 'tmdbRating', 'tmdbVoteCount', 'year', 'plot',
    'poster', 'imdbRating', 'type', 'runtime', 'genre', 'director', 'writer',
    'actors', 'country', 'originalLanguage', 'trailerSite', 'trailerKey',
    'trailerType', 'trailerName', 'trailerOfficial', 'trailerPublishedAt',
    'tagline', 'productionCompanies', 'budget', 'revenue', 'numberOfSeasons',
    'numberOfEpisodes', 'episodeRunTime',
    // ProjectedPeople — null when no PersonCredit rows exist for the title.
    'people',
  ];
  for (const k of requiredString) {
    typeof formatted[k] === 'string' && formatted[k].length > 0
      ? pass(`${k} is non-empty string`)
      : bad(`${k} missing or not string`);
  }
  for (const k of requiredBool) {
    formatted[k] === false
      ? pass(`${k} stubbed to false`)
      : bad(`${k} = ${formatted[k]} (expected false)`);
  }
  const expectedId = `tmdb-${seed.mediaType}-${seed.tmdbId}`;
  formatted.id === expectedId
    ? pass(`id format "${expectedId}"`)
    : bad(`id="${formatted.id}" (expected "${expectedId}")`);
  formatted.mediaType === seed.mediaType
    ? pass(`mediaType preserved (${formatted.mediaType})`)
    : bad(`mediaType="${formatted.mediaType}"`);
  formatted.type === (seed.mediaType === 'tv' ? 'series' : 'movie')
    ? pass(`legacy type field correct (${formatted.type})`)
    : bad(`type="${formatted.type}"`);

  if (seed.posterPath) {
    formatted.poster?.startsWith('https://image.tmdb.org/t/p/w500')
      ? pass('poster URL has TMDb image base prefix')
      : bad(`poster="${formatted.poster}"`);
  }

  // No UserMedia-only fields leaked beyond the stubs we declared
  const allowedKeys = new Set([
    ...requiredString, ...requiredBool, ...optionalAllowedNullable, 'createdAt',
  ]);
  const unexpected = Object.keys(formatted).filter((k) => !allowedKeys.has(k));
  unexpected.length === 0
    ? pass('no unexpected keys in formatted output')
    : bad(`unexpected keys: ${unexpected.join(', ')}`);

  console.log('\n=== 4. JSON-roundtrip safe (no BigInt leaks) ===');
  try {
    const json = JSON.stringify(formatted);
    JSON.parse(json);
    pass('formatted output round-trips through JSON');
  } catch (e) {
    bad(`JSON serialization failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  console.log(`\n=== RESULT: ${fail === 0 ? 'PASS' : 'FAIL'} (${ok} ok, ${fail} fail) ===`);
  await prisma.$disconnect();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
