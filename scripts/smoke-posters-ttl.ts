// Smoke test for the 150-day TTL on the MediaItem.postersJson cache (TMDb ToU
// §1.C), on a real catalog row with cached posters:
//   A. fresh row → DB hit, no TMDb call;
//   B. postersSyncedAt backdated 160 days → refetch, postersSyncedAt becomes now;
//   C. called again at once → DB hit.
// A TMDb call is inferred from postersSyncedAt changing (only a fetch writes it
// back). B leaves the row freshly fetched, as the next picker open after expiry
// would anyway.
//
// Usage:
//   npx tsx scripts/smoke-posters-ttl.ts                 # pick any movie row
//   npx tsx scripts/smoke-posters-ttl.ts 1399 tv         # pin to specific row

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });
import { prisma } from '@/lib/prisma';
import {
  getPostersForMediaItem,
  type MediaTypeKey,
} from '@/lib/media-item-service';

const STALE_AGE_DAYS = 160;

async function pickRow(): Promise<{ tmdbId: number; mediaType: MediaTypeKey; title: string }> {
  const row = await prisma.mediaItem.findFirst({
    where:   { postersSyncedAt: { not: null }, mediaType: 'movie' },
    select:  { tmdbId: true, mediaType: true, title: true },
    orderBy: { id: 'desc' },
  });
  if (!row) {
    throw new Error('No MediaItem with cached posters found — run `npm run backfill:posters` first.');
  }
  return { tmdbId: row.tmdbId, mediaType: row.mediaType as MediaTypeKey, title: row.title };
}

async function captureState(tmdbId: number, mediaType: MediaTypeKey) {
  return prisma.mediaItem.findUnique({
    where:  { tmdbId_mediaType: { tmdbId, mediaType } },
    select: { postersSyncedAt: true, postersJson: true },
  });
}

async function setSyncedAt(tmdbId: number, mediaType: MediaTypeKey, date: Date) {
  await prisma.mediaItem.update({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
    data:  { postersSyncedAt: date },
  });
}

function parseArgs(argv: string[]): { tmdbId: number; mediaType: MediaTypeKey } | null {
  if (argv.length < 4) return null;
  const tmdbId = Number.parseInt(argv[2], 10);
  const mediaType = argv[3];
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    throw new Error(`Invalid tmdbId "${argv[2]}"`);
  }
  if (mediaType !== 'movie' && mediaType !== 'tv') {
    throw new Error(`mediaType must be "movie" or "tv", got "${mediaType}"`);
  }
  return { tmdbId, mediaType };
}

async function main() {
  const args = parseArgs(process.argv);
  let target;
  if (args) {
    const row = await prisma.mediaItem.findUnique({
      where:  { tmdbId_mediaType: args },
      select: { title: true },
    });
    if (!row) {
      throw new Error(`No MediaItem for tmdbId=${args.tmdbId} mediaType=${args.mediaType}`);
    }
    target = { ...args, title: row.title };
  } else {
    target = await pickRow();
  }
  const { tmdbId, mediaType, title } = target;

  console.log(`Test row: [${mediaType}] tmdbId=${tmdbId} "${title}"`);
  console.log('─'.repeat(60));

  // ── Scenario A — fresh row, expect DB HIT
  console.log('\n▶ Scenario A — Fresh row should be DB HIT (no postersSyncedAt change)');
  const beforeA = await captureState(tmdbId, mediaType);
  console.log(`  Before: postersSyncedAt = ${beforeA?.postersSyncedAt?.toISOString() ?? 'NULL'}`);
  const startA = Date.now();
  const postersA = await getPostersForMediaItem(tmdbId, mediaType);
  const elapsedA = Date.now() - startA;
  const afterA = await captureState(tmdbId, mediaType);
  const sameA =
    afterA?.postersSyncedAt?.getTime() === beforeA?.postersSyncedAt?.getTime();
  console.log(`  After:  postersSyncedAt = ${afterA?.postersSyncedAt?.toISOString() ?? 'NULL'}`);
  console.log(`  Posters: ${postersA.length}`);
  console.log(`  Elapsed: ${elapsedA}ms`);
  console.log(`  → ${sameA ? '✅ DB HIT' : '❌ REFETCHED (unexpected)'}`);

  // ── Scenario B — backdate to past-TTL, expect REFETCH
  console.log(`\n▶ Scenario B — Stale row (${STALE_AGE_DAYS}d old) should REFETCH from TMDb`);
  const staleDate = new Date(Date.now() - STALE_AGE_DAYS * 24 * 60 * 60 * 1000);
  await setSyncedAt(tmdbId, mediaType, staleDate);
  const beforeB = await captureState(tmdbId, mediaType);
  console.log(`  Before: postersSyncedAt = ${beforeB?.postersSyncedAt?.toISOString()} (artificially backdated)`);
  const startB = Date.now();
  const postersB = await getPostersForMediaItem(tmdbId, mediaType);
  const elapsedB = Date.now() - startB;
  const afterB = await captureState(tmdbId, mediaType);
  console.log(`  After:  postersSyncedAt = ${afterB?.postersSyncedAt?.toISOString() ?? 'NULL'}`);
  console.log(`  Posters: ${postersB.length}`);
  console.log(`  Elapsed: ${elapsedB}ms  (expect ~300-1000ms for TMDb fetch)`);
  const refreshedB =
    !!afterB?.postersSyncedAt &&
    !!beforeB?.postersSyncedAt &&
    afterB.postersSyncedAt.getTime() > beforeB.postersSyncedAt.getTime();
  console.log(`  → ${refreshedB ? '✅ REFETCHED' : '❌ DB HIT (unexpected)'}`);

  // ── Scenario C — immediately after refresh, expect DB HIT again
  console.log('\n▶ Scenario C — Immediately after refresh, next call should be DB HIT');
  const beforeC = await captureState(tmdbId, mediaType);
  const startC = Date.now();
  const postersC = await getPostersForMediaItem(tmdbId, mediaType);
  const elapsedC = Date.now() - startC;
  const afterC = await captureState(tmdbId, mediaType);
  const sameC =
    afterC?.postersSyncedAt?.getTime() === beforeC?.postersSyncedAt?.getTime();
  console.log(`  Posters: ${postersC.length}`);
  console.log(`  Elapsed: ${elapsedC}ms`);
  console.log(`  → ${sameC ? '✅ DB HIT' : '❌ REFETCHED (unexpected)'}`);

  console.log('\n' + '─'.repeat(60));
  const allPass = sameA && refreshedB && sameC;
  if (allPass) {
    console.log('✅ All scenarios passed — TTL works correctly.');
  } else {
    console.log('❌ One or more scenarios failed — review implementation.');
    process.exit(1);
  }
}

main()
  .catch((err: unknown) => {
    console.error('FATAL:', err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
