// Read-only post-backfill coverage report.
import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';

const prisma = createPrismaClient({ log: ['error'] });

async function main() {
  const [counts] = await prisma.$queryRaw<Array<{
    media_total: bigint;
    media_with_credits: bigint;
    media_without_credits: bigint;
    person_total: bigint;
    credit_total: bigint;
    distinct_credit_keys: bigint;
  }>>`
    SELECT
      (SELECT COUNT(*)::bigint FROM "MediaItem")                           AS media_total,
      (SELECT COUNT(*)::bigint FROM (
        SELECT 1 FROM "MediaItem" mi
        WHERE EXISTS (
          SELECT 1 FROM "PersonCredit" pc
          WHERE pc."mediaId" = mi."tmdbId" AND pc."mediaType" = mi."mediaType"
        )
      ) s)                                                                 AS media_with_credits,
      (SELECT COUNT(*)::bigint FROM (
        SELECT 1 FROM "MediaItem" mi
        WHERE NOT EXISTS (
          SELECT 1 FROM "PersonCredit" pc
          WHERE pc."mediaId" = mi."tmdbId" AND pc."mediaType" = mi."mediaType"
        )
      ) s)                                                                 AS media_without_credits,
      (SELECT COUNT(*)::bigint FROM "Person")                              AS person_total,
      (SELECT COUNT(*)::bigint FROM "PersonCredit")                        AS credit_total,
      (SELECT COUNT(DISTINCT ("mediaId", "mediaType"))::bigint FROM "PersonCredit") AS distinct_credit_keys
  `;

  console.log('='.repeat(60));
  console.log('Backfill coverage report');
  console.log('='.repeat(60));
  console.log(`MediaItem total:                   ${counts.media_total}`);
  console.log(`  with ≥1 PersonCredit:            ${counts.media_with_credits}`);
  console.log(`  without any PersonCredit:        ${counts.media_without_credits}`);
  console.log(`Person rows:                       ${counts.person_total}`);
  console.log(`PersonCredit rows:                 ${counts.credit_total}`);
  console.log(`Distinct (mediaId, mediaType):     ${counts.distinct_credit_keys}`);

  const orphans = await prisma.$queryRaw<Array<{ tmdbId: number; mediaType: string; title: string }>>`
    SELECT mi."tmdbId", mi."mediaType", mi."title"
    FROM "MediaItem" mi
    WHERE NOT EXISTS (
      SELECT 1 FROM "PersonCredit" pc
      WHERE pc."mediaId" = mi."tmdbId" AND pc."mediaType" = mi."mediaType"
    )
    ORDER BY mi."tmdbId"
  `;
  if (orphans.length > 0) {
    console.log('\nMediaItem rows still without PersonCredit:');
    for (const o of orphans) {
      console.log(`  tmdb-${o.tmdbId} ${o.mediaType} "${o.title}"`);
    }
  }

  await prisma.$disconnect();
}

main().catch(async (e: unknown) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
