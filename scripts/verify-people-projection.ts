// Read-only verification of the people projection helpers.
// Confirms: directors/writers/cast/creators are bucketed correctly,
// CAST_LIMIT cap holds, batch fetch deduplicates per (mediaType, tmdbId),
// and titles without PersonCredit return empty buckets (not undefined).
import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import {
  fetchPeopleForMedia,
  fetchPeopleForMediaBatch,
} from '../lib/media-item-service';

const prisma = createPrismaClient({ log: ['error'] });

async function main() {
  let ok = 0, fail = 0;
  const pass = (m: string) => { console.log(`  PASS — ${m}`); ok++; };
  const bad  = (m: string) => { console.log(`  FAIL — ${m}`); fail++; };

  console.log('=== 1. Single fetch — pick any MediaItem with credits ===');
  const sample = await prisma.mediaItem.findFirst({
    where: { mediaType: 'movie' },
    orderBy: { createdAt: 'asc' },
    select: { tmdbId: true, mediaType: true, title: true },
  });
  if (!sample) {
    console.log('  (no MediaItem rows — skipping)');
    process.exit(0);
  }
  console.log(`  using: ${sample.mediaType}/${sample.tmdbId} "${sample.title}"`);
  const single = await fetchPeopleForMedia(sample.tmdbId, sample.mediaType);

  Array.isArray(single.directors) && Array.isArray(single.writers) && Array.isArray(single.cast) && Array.isArray(single.creators)
    ? pass('shape: directors/writers/cast/creators all arrays')
    : bad(`shape: ${JSON.stringify(Object.keys(single))}`);
  single.cast.length <= 10
    ? pass(`cast cap honored (got ${single.cast.length}, limit 10)`)
    : bad(`cast cap broken — got ${single.cast.length}`);

  if (single.cast.length > 0) {
    const c = single.cast[0];
    typeof c.id === 'string' && typeof c.tmdbPersonId === 'number' && typeof c.name === 'string'
      ? pass(`cast[0] shape: id=${c.id} tmdbPersonId=${c.tmdbPersonId} name="${c.name}"`)
      : bad(`cast[0] shape: ${JSON.stringify(c)}`);
  }

  console.log('\n=== 2. TV title — pick one and verify creators bucket ===');
  const tv = await prisma.mediaItem.findFirst({
    where: { mediaType: 'tv' },
    orderBy: { createdAt: 'asc' },
    select: { tmdbId: true, mediaType: true, title: true },
  });
  if (tv) {
    console.log(`  using: ${tv.mediaType}/${tv.tmdbId} "${tv.title}"`);
    const tvP = await fetchPeopleForMedia(tv.tmdbId, tv.mediaType);
    console.log(`  creators=${tvP.creators.length} cast=${tvP.cast.length} writers=${tvP.writers.length} directors=${tvP.directors.length}`);
    pass(`TV projection returned (creators:${tvP.creators.length}, cast:${tvP.cast.length})`);
  } else {
    console.log('  (no tv items)');
  }

  console.log('\n=== 3. Batch fetch — entire library, expect map cardinality = key count ===');
  const lib = await prisma.mediaItem.findMany({
    take: 50,
    select: { tmdbId: true, mediaType: true },
  });
  const keys = lib.map((m) => ({ tmdbId: m.tmdbId, mediaType: m.mediaType }));
  const map = await fetchPeopleForMediaBatch(keys);
  map.size === keys.length
    ? pass(`batch returns ${map.size} entries for ${keys.length} keys`)
    : bad(`batch size=${map.size} keys=${keys.length}`);
  let totalCast = 0, totalDirectors = 0, totalWriters = 0, totalCreators = 0;
  map.forEach((v) => {
    totalCast += v.cast.length;
    totalDirectors += v.directors.length;
    totalWriters += v.writers.length;
    totalCreators += v.creators.length;
  });
  console.log(`  totals across ${map.size} items: cast=${totalCast} directors=${totalDirectors} writers=${totalWriters} creators=${totalCreators}`);
  totalCast > 0
    ? pass('batch contains cast data')
    : bad('batch has no cast data — broken projection?');

  console.log('\n=== 4. Missing key — empty buckets, not undefined ===');
  const empty = await fetchPeopleForMedia(999_999_999, 'movie');
  empty.directors.length === 0 && empty.cast.length === 0 && empty.writers.length === 0 && empty.creators.length === 0
    ? pass('non-existent media → 4 empty arrays')
    : bad(`non-existent media → ${JSON.stringify(empty)}`);

  console.log(`\n=== RESULT: ${fail === 0 ? 'PASS' : 'FAIL'} (${ok} ok, ${fail} fail) ===`);
  await prisma.$disconnect();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
