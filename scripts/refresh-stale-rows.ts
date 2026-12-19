// Bulk refresh of every active MediaItem (tmdbDeletedAt IS NULL) through
// refreshMediaItem. Covers the rows the daily /changes refresh never reaches
// (titles TMDb has not modified recently). Use it for the first catch-up after
// deploy, to recover after the /changes cron failed for a while, or as an
// occasional deep clean with --older-than. See refresh-from-changes.ts.
//
// Usage (also `npm run refresh:stale-rows`):
//   npx tsx scripts/refresh-stale-rows.ts [--type=movie|tv] [--older-than=DAYS]
//     [--limit=N] [--dry-run] [--verbose]
// --older-than: only rows last synced more than DAYS ago, or never;
// --limit=50 or so: a smoke test before a full run.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import {
  refreshMediaItem,
  type MediaTypeKey,
} from '@/lib/media-item-service';

// Same as refresh-from-changes.ts: refreshMediaItem already throttles through
// the 4-slot withTmdbConcurrencyCap; batches are only progress checkpoints.
const REFRESH_BATCH_SIZE = 50;

// Log progress every N processed rows. Long catch-ups (16K rows ≈ 25-40 min
// wall time) need visible heartbeat so the operator knows it's not stuck.
const PROGRESS_EVERY = 100;

type Args = {
  type?:      MediaTypeKey;
  olderThan?: number;   // days
  limit?:     number;
  dryRun:     boolean;
  verbose:    boolean;
};

export function parsePositiveInt(s: string, flag: string): number {
  const n = Number.parseInt(s, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${flag} requires a positive integer, got "${s}"`);
  }
  return n;
}

export function parseArgs(argv: string[]): Args {
  let type:      MediaTypeKey | undefined;
  let olderThan: number | undefined;
  let limit:     number | undefined;
  let dryRun  = false;
  let verbose = false;

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--type=')) {
      const t = a.slice('--type='.length);
      if (t !== 'movie' && t !== 'tv') {
        throw new Error(`--type must be "movie" or "tv", got "${t}"`);
      }
      type = t;
    } else if (a.startsWith('--older-than=')) {
      olderThan = parsePositiveInt(a.slice('--older-than='.length), '--older-than');
    } else if (a.startsWith('--limit=')) {
      limit = parsePositiveInt(a.slice('--limit='.length), '--limit');
    } else if (a === '--dry-run') {
      dryRun = true;
    } else if (a === '--verbose') {
      verbose = true;
    } else {
      throw new Error(`Unknown arg "${a}"`);
    }
  }

  return { type, olderThan, limit, dryRun, verbose };
}

type Row = { tmdbId: number; mediaType: MediaTypeKey; title: string; tmdbSyncedAt: Date | null };

// Always skips soft-deleted rows. `--older-than` includes NULL `tmdbSyncedAt`
// rows: never refreshed counts as older than any day count.
export async function selectStaleRows(args: Args): Promise<Row[]> {
  const ageFilter: Prisma.MediaItemWhereInput = args.olderThan != null
    ? {
        OR: [
          { tmdbSyncedAt: null },
          { tmdbSyncedAt: { lt: new Date(Date.now() - args.olderThan * 86_400_000) } },
        ],
      }
    : {};

  return prisma.mediaItem.findMany({
    where: {
      tmdbDeletedAt: null,
      ...(args.type ? { mediaType: args.type } : {}),
      ...ageFilter,
    },
    select: {
      tmdbId:       true,
      mediaType:    true,
      title:        true,
      tmdbSyncedAt: true,
    },
    // NULLS FIRST — refresh "never-synced" rows first; then ascending by
    // syncedAt so the oldest get refreshed before newer ones, smoothing
    // the catalog's freshness curve.
    orderBy: { tmdbSyncedAt: { sort: 'asc', nulls: 'first' } },
    ...(args.limit != null ? { take: args.limit } : {}),
  }) as Promise<Row[]>;
}

async function main() {
  const t0 = Date.now();
  const args = parseArgs(process.argv);

  console.log(`[refresh-stale-rows] starting`);
  if (args.type)             console.log(`  type filter: ${args.type}`);
  if (args.olderThan != null) console.log(`  older-than:  ${args.olderThan} days (NULL syncedAt included)`);
  if (args.limit != null)     console.log(`  limit:       ${args.limit} rows`);
  if (args.dryRun)            console.log(`  DRY RUN — no DB writes, no refreshMediaItem calls`);

  const rows = await selectStaleRows(args);
  console.log(`  matched ${rows.length} rows in catalog`);

  if (rows.length === 0) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[refresh-stale-rows] nothing to do — completed in ${elapsed}s`);
    return;
  }

  // Dry-run path — log + exit, no mutations.
  if (args.dryRun) {
    if (args.verbose) {
      for (const r of rows) {
        const age = r.tmdbSyncedAt ? `synced ${r.tmdbSyncedAt.toISOString().slice(0, 10)}` : 'never synced';
        console.log(`  [dry-run] would refresh: ${r.mediaType}/${r.tmdbId} "${r.title}" (${age})`);
      }
    }
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[refresh-stale-rows] DRY RUN complete in ${elapsed}s — no mutations`);
    return;
  }

  // Batches run one after another; refreshMediaItem throttles TMDb itself.
  let updated = 0, deleted = 0, failed = 0;
  let lastProgressMark = 0;

  for (let i = 0; i < rows.length; i += REFRESH_BATCH_SIZE) {
    const batch = rows.slice(i, i + REFRESH_BATCH_SIZE);
    await Promise.all(batch.map(async (r) => {
      try {
        const result = await refreshMediaItem(r.tmdbId, r.mediaType);
        if (result === 'updated')      updated++;
        else if (result === 'deleted') deleted++;
        else                           failed++;  // 'not_found' shouldn't happen — we just SELECTed it
        if (args.verbose) {
          console.log(`  ${result}: ${r.mediaType}/${r.tmdbId} "${r.title}"`);
        }
      } catch (err) {
        failed++;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`  failed: ${r.mediaType}/${r.tmdbId} "${r.title}" — ${msg}`);
      }
    }));

    const done = Math.min(i + REFRESH_BATCH_SIZE, rows.length);
    // Skip the heartbeat when we're at the final row — the multi-line
    // summary block below already covers the end-of-run state, so logging
    // a single-line "progress: N/N" right before it is redundant.
    if (done < rows.length && done - lastProgressMark >= PROGRESS_EVERY) {
      console.log(`  progress: ${done}/${rows.length} (${updated} ok, ${deleted} deleted, ${failed} failed)`);
      lastProgressMark = done;
    }
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[refresh-stale-rows] completed in ${elapsed}s`);
  console.log(`  refreshed:    ${updated}`);
  console.log(`  soft-deleted: ${deleted}`);
  console.log(`  failed:       ${failed}`);
}

// Auto-run only when executed directly (not when imported by tests).
// Vitest sets process.env.VITEST=true automatically.
if (!process.env.VITEST) {
  main()
    .catch((err: unknown) => {
      console.error('[refresh-stale-rows] FATAL:', err instanceof Error ? err.message : err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
