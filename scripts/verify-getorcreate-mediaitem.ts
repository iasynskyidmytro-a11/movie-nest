// Runtime smoke-test for getOrCreateMediaItem.
// Seeds a fake MediaItem, exercises the cache-hit path twice, and verifies no
// UserMedia is touched. TMDb fallback is exercised in production by POST
// /api/movies; we don't hit the network here to keep the test deterministic.
import 'dotenv/config';
import { createPrismaClient } from '../lib/create-prisma-client';
import { getOrCreateMediaItem } from '../lib/media-item-service';

const prisma = createPrismaClient();
const TEST_TMDB_ID = 999_999_982;

async function main() {
  let ok = 0;
  let fail = 0;
  const pass = (m: string) => { console.log(`  PASS — ${m}`); ok++; };
  const bad  = (m: string) => { console.log(`  FAIL — ${m}`); fail++; };

  await prisma.mediaItem.deleteMany({
    where: { tmdbId: TEST_TMDB_ID, mediaType: { in: ['movie', 'tv'] } },
  });

  console.log('=== 1. Seed a MediaItem and exercise cache-hit ===');
  const seeded = await prisma.mediaItem.create({
    data: { tmdbId: TEST_TMDB_ID, mediaType: 'movie', title: '__seeded__' },
  });

  const umCountBefore = await prisma.userMedia.count();
  const got = await getOrCreateMediaItem(TEST_TMDB_ID, 'movie');
  got.id === seeded.id
    ? pass(`returned seeded row (${got.id})`)
    : bad(`returned different row id=${got.id}, seeded=${seeded.id}`);
  got.title === '__seeded__'
    ? pass('cache-hit short-circuit avoided overwriting title')
    : bad(`title changed to "${got.title}"`);

  console.log('\n=== 2. Second call still hits cache (no extra row) ===');
  await getOrCreateMediaItem(TEST_TMDB_ID, 'movie');
  const movieRows = await prisma.mediaItem.count({
    where: { tmdbId: TEST_TMDB_ID, mediaType: 'movie' },
  });
  movieRows === 1
    ? pass('exactly 1 movie row after two calls')
    : bad(`expected 1 movie row, got ${movieRows}`);

  console.log('\n=== 3. UserMedia count unchanged ===');
  const umCountAfter = await prisma.userMedia.count();
  umCountAfter === umCountBefore
    ? pass(`UserMedia count unchanged (${umCountAfter})`)
    : bad(`UserMedia drift ${umCountBefore} -> ${umCountAfter}`);

  console.log('\n=== 4. Same tmdbId with mediaType=tv hits a different row ===');
  // Pre-seed a tv row too so we don't hit TMDb here.
  const tvSeed = await prisma.mediaItem.create({
    data: { tmdbId: TEST_TMDB_ID, mediaType: 'tv', title: '__seeded_tv__' },
  });
  const gotTv = await getOrCreateMediaItem(TEST_TMDB_ID, 'tv');
  gotTv.id === tvSeed.id && gotTv.id !== seeded.id
    ? pass('tv lookup returns the tv row, distinct from movie')
    : bad(`tv lookup got id=${gotTv.id} (expected ${tvSeed.id})`);

  console.log('\n=== Cleanup ===');
  const r = await prisma.mediaItem.deleteMany({
    where: { tmdbId: TEST_TMDB_ID, mediaType: { in: ['movie', 'tv'] } },
  });
  console.log(`  deleted ${r.count} test rows`);

  console.log(`\n=== RESULT: ${fail === 0 ? 'PASS' : 'FAIL'} (${ok} ok, ${fail} fail) ===`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
