import 'dotenv/config';
import { createPrismaClient } from '../lib/create-prisma-client';

const prisma = createPrismaClient();

async function main() {
  const dupes = await prisma.$queryRaw<
    Array<{ tmdbId: number; mediaType: string; cnt: bigint }>
  >`
    SELECT "tmdbId", "mediaType", COUNT(*)::bigint AS cnt
    FROM "MediaItem"
    GROUP BY 1, 2
    HAVING COUNT(*) > 1
  `;

  const orphans = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*)::bigint AS cnt
    FROM "UserMedia" um
    LEFT JOIN "MediaItem" mi ON mi.id = um."mediaItemId"
    WHERE mi.id IS NULL
  `;

  const mediaTypes = await prisma.$queryRaw<
    Array<{ mediaType: string; cnt: bigint }>
  >`
    SELECT "mediaType", COUNT(*)::bigint AS cnt
    FROM "MediaItem"
    GROUP BY 1
    ORDER BY 1
  `;

  const totals = await prisma.$queryRaw<
    Array<{ media_items: bigint; user_media: bigint }>
  >`
    SELECT
      (SELECT COUNT(*)::bigint FROM "MediaItem")  AS media_items,
      (SELECT COUNT(*)::bigint FROM "UserMedia")  AS user_media
  `;

  const t = totals[0];
  console.log('=== TOTALS ===');
  console.log(`MediaItem rows: ${t.media_items}`);
  console.log(`UserMedia rows: ${t.user_media}`);

  console.log('\n=== CHECK 1: duplicate (tmdbId, mediaType) — must be 0 ===');
  if (dupes.length === 0) console.log('OK — no duplicates');
  else {
    console.log(`FAIL — ${dupes.length} duplicate pair(s):`);
    for (const d of dupes) {
      console.log(`  tmdbId=${d.tmdbId} mediaType=${d.mediaType} count=${d.cnt}`);
    }
  }

  console.log('\n=== CHECK 2: orphan UserMedia rows — must be 0 ===');
  console.log(orphans[0].cnt === 0n ? 'OK — no orphans' : `FAIL — ${orphans[0].cnt} orphan(s)`);

  console.log('\n=== CHECK 3: mediaType distribution — must be only movie/tv ===');
  const allowed = new Set(['movie', 'tv']);
  let unexpected = false;
  for (const r of mediaTypes) {
    const flag = allowed.has(r.mediaType) ? 'OK' : 'UNEXPECTED';
    if (!allowed.has(r.mediaType)) unexpected = true;
    console.log(`  ${r.mediaType}: ${r.cnt} (${flag})`);
  }

  console.log('\n=== INFO: tmdbId values present as both movie and tv ===');
  const crossings = await prisma.$queryRaw<
    Array<{ tmdbId: number; types: string[] }>
  >`
    SELECT "tmdbId", array_agg(DISTINCT "mediaType") AS types
    FROM "MediaItem"
    GROUP BY "tmdbId"
    HAVING COUNT(DISTINCT "mediaType") > 1
  `;
  console.log(`Crossing rows: ${crossings.length}`);
  for (const c of crossings) console.log(`  tmdbId=${c.tmdbId} types=${c.types.join(',')}`);

  const ok = dupes.length === 0 && orphans[0].cnt === 0n && !unexpected;
  console.log(`\n=== RESULT: ${ok ? 'PASS — safe to migrate' : 'FAIL — DO NOT migrate'} ===`);
  process.exit(ok ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(2);
});
