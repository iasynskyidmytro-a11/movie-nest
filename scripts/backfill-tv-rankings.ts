// Builds TopMovieRanking snapshots for the TV decades (lib/decade.ts); each
// snapshot is built atomically by buildYearSnapshot (lib/ranking-service.ts).
// The table also stores TV rows (see the schema). For TV, `year` holds the
// decade start (1980 = "1980s") and the only sort is rating: TMDB has no
// revenue for series. Never touches UserMedia.
//
// Then it loads the series of the all-time top that the catalogue does not hold
// (loadAllTimeTitles): that top has no snapshot, it is read from MediaItem.
// ~2 TMDB calls per new title.
//
// Usage:
//   npx tsx scripts/backfill-tv-rankings.ts \
//     [--decade=1990 | --all-time] [--resume] [--rebuild] [--dry-run]
// --decade: one decade only; --all-time: only the series of the all-time top;
// --resume: skip decades that already have a snapshot; --rebuild: rebuild them
// anyway.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { buildYearSnapshot, loadAllTimeTitles } from '../lib/ranking-service';
import { SUPPORTED_DECADES, isDecade, type Decade } from '../lib/decade';
import { runTmdbInBackground } from '../lib/tmdb';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

interface CliArgs {
  decades: readonly Decade[]; // resolved selection (none, single or all)
  allTime: boolean;
  resume:  boolean;
  rebuild: boolean;
  dryRun:  boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    decades: SUPPORTED_DECADES,
    allTime: true,
    resume:  false,
    rebuild: false,
    dryRun:  false,
  };

  let parts = 0;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npx tsx scripts/backfill-tv-rankings.ts ' +
        '[--decade=1990 | --all-time] [--resume] [--rebuild] [--dry-run]\n\n' +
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
      out.allTime = false;
      parts++;
    } else if (arg === '--all-time') {
      out.decades = [];
      out.allTime = true;
      parts++;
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

  if (parts > 1) {
    throw new Error('Only one of --decade and --all-time, once');
  }
  return out;
}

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
// Fast: hits the @@unique([year, sort, rank, mediaType]) index.
async function snapshotExists(decade: Decade): Promise<boolean> {
  const found = await prisma.topMovieRanking.findFirst({
    where:  { year: decade, sort: 'rating', mediaType: 'tv' },
    select: { id: true },
  });
  return found != null;
}

interface Stats {
  attempted: number;
  inserted:  number;
  skipped:   number; // resume-skipped (snapshot already existed)
  empty:     number; // TMDB returned no rows for the decade
  failed:    number;
  notLoaded: number; // series of the all-time top that could not be loaded
}

function emptyStats(): Stats {
  return { attempted: 0, inserted: 0, skipped: 0, empty: 0, failed: 0, notLoaded: 0 };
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

  if (args.dryRun) {
    console.log(`[DRY RUN] ${decade}s → would fetch up to 5 pages`);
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
      // during a TMDB outage). For a sparse early decade the empty result is the
      // legitimate truth.
      console.log(`  ${decade}s → empty dataset`);
      stats.empty++;
    } else {
      console.log(
        `  ${decade}s → candidates=${result.candidates} ` +
        `inserted=${result.inserted}`,
      );
      stats.inserted += result.inserted;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[ERROR] ${decade}s failed: ${msg}`);
    stats.failed++;
  }
}

async function processAllTime(args: CliArgs, stats: Stats): Promise<void> {
  console.log('Processing the series of the all-time top');
  if (args.dryRun) {
    console.log('[DRY RUN] all-time → would fetch up to 10 pages and load the series that are missing');
    return;
  }
  try {
    const result = await loadAllTimeTitles('tv');
    console.log(`  all-time → listed=${result.listed} added=${result.added} failures=${result.catalogFailures}`);
    stats.notLoaded += result.catalogFailures;
  } catch (err) {
    console.error(`[ERROR] all-time failed: ${err instanceof Error ? err.message : String(err)}`);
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
    `decades=${args.decades.join(',') || '-'}  all-time=${args.allTime}  ` +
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

    // Pause between decades. lib/tmdb.ts already handles in-call 429
    // and network retries with exponential backoff; the throttle here keeps
    // sustained TMDB call rate under the per-second cap.
    if (!args.dryRun && throttleMs > 0) {
      await sleep(throttleMs);
    }
  }
  if (args.allTime) await processAllTime(args, stats);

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
  console.log(`Titles not loaded:      ${stats.notLoaded}`);

  await prisma.$disconnect();
  process.exit(stats.failed + stats.notLoaded > 0 ? 1 : 0);
}

runTmdbInBackground(main).catch(async (e: unknown) => {
  console.error('Fatal:', e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exit(2);
});
