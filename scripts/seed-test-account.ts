// Seeds a test account with UserMedia rows for every active MediaItem, for
// surfaces that need a full library (e.g. /changes soft-delete propagation).
// Idempotent: only inserts titles the account does not have yet.
//
// Usage (call tsx directly: PowerShell drops flags passed through `npm run`):
//   npx tsx scripts/seed-test-account.ts --email=test.account@example.com
//     [--type=movie|tv] [--bucket=wishlist] [--dry-run]
// New rows go to /nest unless --bucket=wishlist; --dry-run only reports.
//
// SAFETY: local development database only. `assertLocalDatabase`
// (lib/local-database-guard.ts) runs first and refuses production, hosting
// platforms, any database that is not on this computer, and half-switched
// configurations. It cannot be overridden. Unlike seed-user-library.ts this
// script WRITES by default - use --dry-run first, and never give it the
// address of a real account: it adds the whole catalog to that library.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { prisma } from '@/lib/prisma';
import { assertLocalDatabase, type LocalDatabaseTarget } from '../lib/local-database-guard';

/**
 * Refuses to run unless the environment describes a local development
 * database, so a DATABASE_URL that points at production (copied from
 * .env.production, or left in the shell by another script) cannot bury a real
 * user's library under ~16K test entries. Thin wrapper around the guard in
 * lib/local-database-guard.ts, which documents every condition (production,
 * hosting platforms, parsed DATABASE_URL / DIRECT_URL, public app URLs, no
 * Docker service names such as "db") and has no override.
 *
 * Exported so the unit test can call it directly.
 */
export function assertSafeDatabaseUrl(): LocalDatabaseTarget {
  return assertLocalDatabase('seed-test-account');
}

type Args = {
  email:   string;
  type?:   'movie' | 'tv';
  bucket:  'nest' | 'wishlist';
  dryRun:  boolean;
};

function parseArgs(argv: string[]): Args {
  let email: string | undefined;
  let type:  'movie' | 'tv' | undefined;
  let bucket: 'nest' | 'wishlist' = 'nest';
  let dryRun = false;

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--email=')) {
      email = a.slice('--email='.length);
    } else if (a.startsWith('--type=')) {
      const t = a.slice('--type='.length);
      if (t !== 'movie' && t !== 'tv') {
        throw new Error(`--type must be "movie" or "tv", got "${t}"`);
      }
      type = t;
    } else if (a.startsWith('--bucket=')) {
      const b = a.slice('--bucket='.length);
      if (b !== 'nest' && b !== 'wishlist') {
        throw new Error(`--bucket must be "nest" or "wishlist", got "${b}"`);
      }
      bucket = b;
    } else if (a === '--dry-run') {
      dryRun = true;
    } else {
      throw new Error(`Unknown arg "${a}"`);
    }
  }

  if (!email) throw new Error('--email is required');
  return { email, type, bucket, dryRun };
}

async function main() {
  // First thing, before the arguments are parsed and before any query:
  // throws unless this is a local development database.
  const target = assertSafeDatabaseUrl();

  const t0 = Date.now();
  const args = parseArgs(process.argv);

  console.log(`[seed-test-account] email: ${args.email}`);
  console.log(`  database: "${target.database}" on ${target.host}:${target.port}`);
  if (args.type) console.log(`  type filter: ${args.type}`);
  console.log(`  bucket: ${args.bucket}`);
  if (args.dryRun) console.log(`  DRY RUN — no writes`);

  const user = await prisma.user.findUnique({
    where:  { email: args.email },
    select: { id: true, email: true },
  });
  if (!user) {
    throw new Error(
      `No user found with email "${args.email}" — create the account first (sign in once via /login or seed via direct Prisma insert).`,
    );
  }
  console.log(`  user id: ${user.id}`);

  const mediaItems = await prisma.mediaItem.findMany({
    where:  {
      tmdbDeletedAt: null,
      ...(args.type ? { mediaType: args.type } : {}),
    },
    select: { id: true, mediaType: true },
  });
  console.log(`  catalog: ${mediaItems.length} active MediaItem rows`);

  if (mediaItems.length === 0) {
    console.log(`[seed-test-account] nothing to seed — exiting.`);
    return;
  }

  const existing = await prisma.userMedia.findMany({
    where:  { userId: user.id },
    select: { mediaItemId: true },
  });
  const existingIds = new Set(existing.map((u) => u.mediaItemId));
  console.log(`  user already has: ${existingIds.size} UserMedia rows`);

  const missing = mediaItems.filter((m) => !existingIds.has(m.id));
  console.log(`  to insert: ${missing.length} new UserMedia rows`);

  if (missing.length === 0) {
    console.log(`[seed-test-account] user already has all active MediaItems — nothing to do.`);
    return;
  }

  if (args.dryRun) {
    console.log(`[seed-test-account] DRY RUN — would insert ${missing.length} rows. Exiting.`);
    return;
  }

  // Bulk insert. `createMany` skips duplicates implicitly via
  // skipDuplicates=true so a concurrent insert race doesn't crash us.
  // bucketEnteredAt = now matches what POST /api/movies does on first add.
  const now = new Date();
  const inWishList = args.bucket === 'wishlist';
  const result = await prisma.userMedia.createMany({
    data: missing.map((m) => ({
      userId:          user.id,
      mediaItemId:     m.id,
      inWatchList:     true,       // matches existing POST /api/movies convention
      inWishList,
      bucketEnteredAt: now,
    })),
    skipDuplicates: true,
  });

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[seed-test-account] inserted ${result.count} rows in ${elapsed}s`);

  const finalCount = await prisma.userMedia.count({ where: { userId: user.id } });
  console.log(`  user now has: ${finalCount} UserMedia rows total`);
}

// Skip auto-run during Vitest (matches the convention in
// refresh-from-changes.ts and refresh-stale-rows.ts so the unit test can
// import `assertSafeDatabaseUrl` without triggering main()).
if (!process.env.VITEST) {
  main()
    .catch((err: unknown) => {
      console.error('[seed-test-account] FATAL:', err instanceof Error ? err.message : err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
