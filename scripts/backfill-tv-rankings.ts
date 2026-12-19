// Builds TopMovieRanking snapshots for the TV decades (1940s-2020s); each
// snapshot is built atomically by buildYearSnapshot (lib/ranking-service.ts).
// The table also stores TV rows (see the schema). For TV, `year` holds the
// decade start (1980 = "1980s") and the only sort is rating: TMDB has no
// revenue for series. Never touches UserMedia. The first run also ingests up to
// ~900 TV titles into MediaItem (~2 TMDB calls per new title), so it is slow.
//
// Usage:
//   npx tsx scripts/backfill-tv-rankings.ts \
//     [--decade=1990] [--resume] [--rebuild] [--dry-run]
// --decade: one decade only; --resume: skip decades that already have a
// snapshot; --rebuild: rebuild them anyway.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { PrismaClient } from '@prisma/client';
import { buildYearSnapshot } from '../lib/ranking-service';
import { SUPPORTED_DECADES, isDecade, type Decade } from '../lib/decade';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

// ─── CLI ──────────────────────────────────────────────────────────────────────

interface CliArgs {
  decades: readonly Decade[]; // resolved selection (single or all)
  resume:  boolean;
  rebuild: boolean;
  dryRun:  boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    decades: SUPPORTED_DECADES,
    resume:  false,
    rebuild: false,
    dryRun:  false,
  };

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npx tsx scripts/backfill-tv-rankings.ts ' +
        '[--decade=1990] [--resume] [--rebuild] [--dry-run]\n\n' +
        'Supported decades: ' + SUPPORTED_DECADES.join(', '),
      );
      process.exit(0);
    } else if (arg.startsWith('--decade=')) {
      const raw = arg.slice('--decade='.length);
      const v = parseInt(raw, 10);
      if (!isDecade(v)) {
        throw new Error(
          `Invalid --decade value: "${raw}". Allowed: ${SUPPORTED_DECADES.join(', ')}`,
        );
      }
      out.decades = [v];
    } else if (arg === '--resume') {
      out.resume = true;
    } else if (arg === '--rebuild') {
      out.rebuild = true;
    } else if (arg === '--dry-run') {
      out.dryRun = true;
    } else {
      throw new Error(`Unknown argument: "${arg}"`);
    }
  }

  return out;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function getThrottleMs(): number {
  const raw = process.env.TMDB_THROTTLE_MS;
  if (!raw) return 200;
  const v = parseInt(raw, 10);
  return Number.isFinite(v) && v >= 0 ? v : 200;
}

// Resume check: does any TV snapshot row already exist for this decade?
// Fast: hits the @@unique([year, sort, rank]) index, narrowed by mediaType.
async function snapshotExists(decade: Decade): Promise<boolean> {
  const found = await prisma.topMovieRanking.findFirst({
    where:  { year: decade, sort: 'rating', mediaType: 'tv' },
    select: { id: true },
  });
  return found != null;
}

// ─── Main loop ────────────────────────────────────────────────────────────────

interface Stats {
  attempted: number;
  inserted:  number;
  skipped:   number; // resume-skipped (snapshot already existed)
  empty:     number; // TMDB returned no rows for the decade
  failed:    number;
}

function emptyStats(): Stats {
  return { attempted: 0, inserted: 0, skipped: 0, empty: 0, failed: 0 };
}

async function processDecade(
  decade: Decade,
  args:   CliArgs,
  index:  number,
  total:  number,
  stats:  Stats,
): Promise<void> {
  console.log(`Processing ${index} / ${total} → ${decade}s`);

  if (args.resume && !args.rebuild) {
    if (await snapshotExists(decade)) {
      console.log(`  [SKIP]  ${decade}s → snapshot exists (use --rebuild to force)`);
      stats.skipped++;
      return;
    }
  }

  // Dry-run — print upper-bound estimate without TMDB calls or DB writes.
  if (args.dryRun) {
    console.log(`[DRY RUN] ${decade}s → would fetch up to 5 pages (~100 candidates)`);
    stats.attempted++;
    return;
  }

  stats.attempted++;
  try {
    const result = await buildYearSnapshot({
      year:      decade,    // decade-start year stored in the year column
      mediaType: 'tv',
      sort:      'rating',  // TV is rating-only
    });
    if (result.skipped) {
      // TMDB returned zero candidates. buildYearSnapshot intentionally does
      // not write in this case (avoids wiping a previously-good snapshot
      // during a TMDB outage). For sparse early decades (1940s, 1950s) the
      // empty result is the legitimate truth.
      console.log(`  ${decade}s → empty dataset`);
      stats.empty++;
    } else {
      console.log(
        `  ${decade}s → candidates=${result.candidates} ` +
        `inserted=${result.inserted} failures=${result.catalogFailures}`,
      );
      stats.inserted += result.inserted;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[ERROR] ${decade}s failed: ${msg}`);
    stats.failed++;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const totalDecades = args.decades.length;
  const throttleMs = getThrottleMs();

  console.log('='.repeat(70));
  console.log('BACKFILL: top tv rankings');
  console.log('='.repeat(70));
  console.log(
    `decades=${args.decades.join(',')}  ` +
    `resume=${args.resume}  rebuild=${args.rebuild}  dry-run=${args.dryRun}  ` +
    `throttle=${throttleMs}ms`,
  );
  console.log(`total decades=${totalDecades}`);
  console.log('');

  const stats = emptyStats();
  let index = 0;
  for (const decade of args.decades) {
    index++;
    await processDecade(decade, args, index, totalDecades, stats);

    // Pause between decades. buildYearSnapshot already handles in-call 429
    // and network retries with exponential backoff; the throttle here keeps
    // sustained TMDB call rate under the per-second cap.
    if (!args.dryRun && throttleMs > 0) {
      await sleep(throttleMs);
    }
  }

  console.log('');
  console.log('='.repeat(70));
  console.log(args.dryRun ? 'DRY-RUN SUMMARY' : 'BACKFILL SUMMARY');
  console.log('='.repeat(70));
  console.log(`Total decades:          ${totalDecades}`);
  console.log(`Attempted (built):      ${stats.attempted}`);
  console.log(`Inserted rows:          ${stats.inserted}`);
  console.log(`Empty datasets:         ${stats.empty}`);
  console.log(`Skipped (resume):       ${stats.skipped}`);
  console.log(`Failed:                 ${stats.failed}`);

  await prisma.$disconnect();
  process.exit(stats.failed > 0 ? 1 : 0);
}

main().catch(async (e: unknown) => {
  console.error('Fatal:', e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exit(2);
});
