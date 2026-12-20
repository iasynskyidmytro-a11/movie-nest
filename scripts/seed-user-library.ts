// Adds the entire MediaItem catalog (~16k titles) to one user's library, for
// stress-testing bulk operations (Watchlist edit mode, Bulk move).
//
// Usage (call tsx directly - PowerShell drops flags passed through `npm run`):
//   npx tsx scripts/seed-user-library.ts <email>            # preview, writes nothing
//   npx tsx scripts/seed-user-library.ts <email> --commit   # real run
//
// SAFETY
// - Local development database only. `assertLocalDatabase` (see
//   lib/local-database-guard.ts) runs before a database client exists and
//   refuses production, hosting platforms, any database that is not on this
//   computer, and half-switched configurations. It cannot be overridden.
// - FAIL-CLOSED: the default is a preview; rows are inserted only with
//   `--commit`. Read the preview first: this script adds the WHOLE catalog
//   to the account. Pointed at a real account it buries that library under
//   thousands of rows - check the "Already owned" line before committing.
//
// Defaults match POST /api/movies: inWishList=false (Nest), inWatchList=true.
// Idempotent — re-running skips rows the user already owns via the
// (userId, mediaItemId) composite unique on UserMedia.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { assertLocalDatabase } from '../lib/local-database-guard';

const BATCH_SIZE = 5000;
const USAGE = 'Usage: npx tsx scripts/seed-user-library.ts <email> [--commit]';

async function main() {
  // First thing, before the arguments are even looked at and before a
  // database client is created: is this a local development database?
  // Throws (and the process exits non-zero) when it is not.
  const target = assertLocalDatabase('seed-user-library');

  const args = process.argv.slice(2);
  const commit = args.includes('--commit');
  const unknownFlags = args.filter(a => a.startsWith('--') && a !== '--commit');
  const positional = args.filter(a => !a.startsWith('--'));
  if (unknownFlags.length > 0 || positional.length !== 1) {
    if (unknownFlags.length > 0) console.error(`Unknown flag: ${unknownFlags.join(', ')}`);
    console.error(USAGE);
    process.exit(1);
  }
  const email = positional[0];

  const prisma = createPrismaClient();
  try {
    console.log(`Target database: "${target.database}" on ${target.host}:${target.port}`);

    const user = await prisma.user.findUnique({
      where:  { email },
      select: { id: true, email: true },
    });
    if (!user) {
      console.error(`User not found: ${email}`);
      process.exitCode = 1;
      return;
    }

    console.log(`Account: ${user.email} (id=${user.id})`);

    const [mediaItems, existing] = await Promise.all([
      prisma.mediaItem.findMany({ select: { id: true } }),
      prisma.userMedia.findMany({
        where:  { userId: user.id },
        select: { mediaItemId: true },
      }),
    ]);

    const existingIds = new Set(existing.map(e => e.mediaItemId));
    const seedTs = new Date();
    const toInsert = mediaItems
      .filter(m => !existingIds.has(m.id))
      .map(m => ({ userId: user.id, mediaItemId: m.id, bucketEnteredAt: seedTs }));

    console.log(`Catalog size: ${mediaItems.length}`);
    console.log(`Already owned: ${existingIds.size}`);
    console.log(`To insert: ${toInsert.length}`);

    if (toInsert.length === 0) {
      console.log('Nothing to do.');
      return;
    }

    if (!commit) {
      console.log('PREVIEW - nothing was written. Re-run with --commit to insert these rows.');
      return;
    }

    const startedAt = Date.now();
    let inserted = 0;
    for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
      const chunk = toInsert.slice(i, i + BATCH_SIZE);
      const r = await prisma.userMedia.createMany({
        data:           chunk,
        skipDuplicates: true,
      });
      inserted += r.count;
      console.log(`  batch ${Math.floor(i / BATCH_SIZE) + 1}: +${r.count} (running ${inserted})`);
    }

    const elapsedMs = Date.now() - startedAt;
    console.log(`Done. Inserted ${inserted} UserMedia rows for ${user.email} in ${elapsedMs}ms.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
