// Post-migration verification: ensure composite unique (tmdbId, mediaType) works
// and the legacy single-tmdbId unique index is gone. Cleans up any rows it inserts.
import 'dotenv/config';
import { createPrismaClient } from '../lib/create-prisma-client';

const prisma = createPrismaClient();

const TEST_TMDB_ID = 999_999_991;

async function main() {
  let ok = 0;
  let fail = 0;
  const created: string[] = [];

  function pass(msg: string) { console.log(`  PASS — ${msg}`); ok++; }
  function bad(msg: string)  { console.log(`  FAIL — ${msg}`); fail++; }

  console.log('=== 1. Index inventory on MediaItem ===');
  const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'MediaItem'
    ORDER BY indexname
  `;
  for (const idx of indexes) console.log(`  ${idx.indexname}`);

  const hasOldUnique = indexes.some((i) => i.indexname === 'MediaItem_tmdbId_key');
  const hasNewUnique = indexes.some(
    (i) => i.indexname === 'MediaItem_tmdbId_mediaType_key' && i.indexdef.includes('UNIQUE'),
  );
  hasOldUnique
    ? bad('legacy MediaItem_tmdbId_key still present')
    : pass('legacy MediaItem_tmdbId_key dropped');
  hasNewUnique
    ? pass('MediaItem_tmdbId_mediaType_key (UNIQUE) present')
    : bad('MediaItem_tmdbId_mediaType_key missing or not UNIQUE');

  console.log('\n=== 2. Insert movie + tv with the same tmdbId ===');
  try {
    const movieRow = await prisma.mediaItem.create({
      data: { tmdbId: TEST_TMDB_ID, mediaType: 'movie', title: '__test_movie__' },
    });
    created.push(movieRow.id);
    pass(`movie row created (${movieRow.id})`);

    const tvRow = await prisma.mediaItem.create({
      data: { tmdbId: TEST_TMDB_ID, mediaType: 'tv', title: '__test_tv__' },
    });
    created.push(tvRow.id);
    pass(`tv row created with same tmdbId=${TEST_TMDB_ID} (${tvRow.id})`);
  } catch (e) {
    bad(`unexpected create failure: ${e instanceof Error ? e.message : String(e)}`);
  }

  console.log('\n=== 3. Composite unique violation on duplicate (tmdbId, mediaType) ===');
  try {
    await prisma.mediaItem.create({
      data: { tmdbId: TEST_TMDB_ID, mediaType: 'movie', title: '__should_fail__' },
    });
    bad('duplicate (tmdbId, mediaType) was inserted — composite unique not enforced');
  } catch (e) {
    if (e instanceof Error && e.message.includes('Unique constraint')) {
      pass('duplicate (tmdbId, mediaType) correctly rejected');
    } else {
      bad(`unexpected error on dup insert: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log('\n=== 4. findUnique by composite key returns the right row ===');
  const movieByKey = await prisma.mediaItem.findUnique({
    where: { tmdbId_mediaType: { tmdbId: TEST_TMDB_ID, mediaType: 'movie' } },
  });
  const tvByKey = await prisma.mediaItem.findUnique({
    where: { tmdbId_mediaType: { tmdbId: TEST_TMDB_ID, mediaType: 'tv' } },
  });
  movieByKey?.title === '__test_movie__' ? pass('movie lookup ok') : bad(`movie lookup got ${movieByKey?.title}`);
  tvByKey?.title === '__test_tv__' ? pass('tv lookup ok') : bad(`tv lookup got ${tvByKey?.title}`);

  console.log('\n=== 5. Cleanup ===');
  if (created.length > 0) {
    const r = await prisma.mediaItem.deleteMany({ where: { id: { in: created } } });
    console.log(`  deleted ${r.count} test row(s)`);
  }

  console.log(`\n=== RESULT: ${fail === 0 ? 'PASS' : 'FAIL'} (${ok} ok, ${fail} fail) ===`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
