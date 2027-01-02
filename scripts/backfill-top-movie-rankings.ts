// Builds movie TopMovieRanking snapshots for every (year, sort) up to the
// current year, one lib/ranking-service.ts buildYearSnapshot call each: revenue
// from 1870, rating from its first year (lib/ranking-rules.ts).
// Years before 1900 are mostly empty on TMDB; an empty answer writes nothing.
//
// Before them it loads the films of the all-time top that the catalogue does not
// hold (loadAllTimeTitles): that top has no snapshot, it is read from MediaItem.
// First, because the vote floors of the years are worked out from the catalogue.
//
// Never touches UserMedia. Idempotent; --resume skips built pairs, --rebuild
// forces all.
//
// Usage:
//   npx tsx scripts/backfill-top-movie-rankings.ts \
//     [--start=1870] [--end=2026] [--sort=rating|revenue|all] \
//     [--all-time] [--resume] [--rebuild] [--dry-run]
// --all-time: only the films of the all-time top. They are left out of a run with
// --start, --end or --sort=revenue.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import {
  buildYearSnapshot,
  loadAllTimeTitles,
  type RankingSort,
} from '../lib/ranking-service';
import { FIRST_MOVIE_YEAR } from '../lib/ranking-rules';
import { runTmdbInBackground } from '../lib/tmdb';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

interface CliArgs {
  start:    number;
  end:      number;
  sort:     'rating' | 'revenue' | 'all';
  years:    boolean;
  allTime:  boolean;
  resume:   boolean;
  rebuild:  boolean;
  dryRun:   boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const currentYear = new Date().getFullYear();
  const out: CliArgs = {
    start:   1870,
    end:     currentYear,
    sort:    'all',
    years:   true,
    allTime: true,
    resume:  false,
    rebuild: false,
    dryRun:  false,
  };

  let onlyAllTime = false;
  let selected = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npx tsx scripts/backfill-top-movie-rankings.ts ' +
        '[--start=1870] [--end=' + currentYear + '] ' +
        '[--sort=rating|revenue|all] [--all-time] [--resume] [--rebuild] [--dry-run]',
      );
      process.exit(0);
    } else if (arg.startsWith('--start=')) {
      const v = parseInt(arg.slice('--start='.length), 10);
      if (Number.isInteger(v)) out.start = v;
      selected = true;
      out.allTime = false;
    } else if (arg.startsWith('--end=')) {
      const v = parseInt(arg.slice('--end='.length), 10);
      if (Number.isInteger(v)) out.end = v;
      selected = true;
      out.allTime = false;
    } else if (arg.startsWith('--sort=')) {
      const v = arg.slice('--sort='.length);
      if (v === 'rating' || v === 'revenue' || v === 'all') {
        out.sort = v;
      } else {
        throw new Error(`Invalid --sort value: "${v}" (expected rating|revenue|all)`);
      }
      selected = true;
      if (v === 'revenue') out.allTime = false;
    } else if (arg === '--all-time') {
      onlyAllTime = true;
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

  if (out.end < out.start) {
    throw new Error(`--end (${out.end}) must be >= --start (${out.start})`);
  }
  if (onlyAllTime) {
    if (selected) throw new Error('--all-time goes without --start, --end and --sort');
    out.years = false;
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

// Resume check: does any snapshot row already exist for (year, sort)?
// Fast: hits the @@unique([year, sort, rank, mediaType]) index.
async function snapshotExists(year: number, sort: RankingSort): Promise<boolean> {
  const found = await prisma.topMovieRanking.findFirst({
    where: { year, sort },
    select: { id: true },
  });
  return found != null;
}

function snapshotsToBuild({ start, end, sort, years }: CliArgs): Array<{ year: number; sort: RankingSort }> {
  if (!years) return [];
  const sorts: RankingSort[] = sort === 'all' ? ['rating', 'revenue'] : [sort];
  const out: Array<{ year: number; sort: RankingSort }> = [];
  for (let year = start; year <= end; year++) {
    for (const s of sorts) {
      if (s === 'rating' && year < FIRST_MOVIE_YEAR.rating) continue;
      out.push({ year, sort: s });
    }
  }
  return out;
}

interface Stats {
  attempted: number;
  inserted:  number;
  skipped:   number; // resume-skipped (snapshot already existed)
  empty:     number;
  failed:    number;
  notLoaded: number; // films of the all-time top that could not be loaded
}

function emptyStats(): Stats {
  return { attempted: 0, inserted: 0, skipped: 0, empty: 0, failed: 0, notLoaded: 0 };
}

async function processSnapshot(
  year: number,
  sort: RankingSort,
  args: CliArgs,
  index: number,
  total: number,
  stats: Stats,
): Promise<void> {
  console.log(`Processing ${index} / ${total} snapshots → ${year} ${sort}`);

  if (args.resume && !args.rebuild) {
    if (await snapshotExists(year, sort)) {
      console.log(`  [SKIP]  ${year} ${sort} → snapshot exists (use --rebuild to force)`);
      stats.skipped++;
      return;
    }
  }

  if (args.dryRun) {
    console.log(`[DRY RUN] ${year} ${sort} → would fetch up to 5 pages`);
    stats.attempted++;
    return;
  }

  stats.attempted++;
  try {
    const result = await buildYearSnapshot({ year, mediaType: 'movie', sort });
    if (result.skipped) {
      // No candidates from TMDB: buildYearSnapshot writes nothing, so an
      // outage cannot wipe a good snapshot. Counted separately here.
      console.log(`${year} ${sort} → empty dataset`);
      stats.empty++;
    } else {
      console.log(
        `${year} ${sort} → candidates=${result.candidates} ` +
        `inserted=${result.inserted}`,
      );
      stats.inserted += result.inserted;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[ERROR] ${year} ${sort} failed: ${msg}`);
    stats.failed++;
  }
}

async function processAllTime(args: CliArgs, stats: Stats): Promise<void> {
  console.log('Processing the films of the all-time top');
  if (args.dryRun) {
    console.log('[DRY RUN] all-time → would fetch up to 10 pages and load the films that are missing');
    return;
  }
  try {
    const result = await loadAllTimeTitles('movie');
    console.log(`  all-time → listed=${result.listed} added=${result.added} failures=${result.catalogFailures}`);
    stats.notLoaded += result.catalogFailures;
  } catch (err) {
    console.error(`[ERROR] all-time failed: ${err instanceof Error ? err.message : String(err)}`);
    stats.failed++;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const snapshots = snapshotsToBuild(args);
  const totalSnapshots = snapshots.length;
  const throttleMs = getThrottleMs();

  console.log('='.repeat(70));
  console.log('BACKFILL: top movie rankings');
  console.log('='.repeat(70));
  console.log(
    `range=${args.years ? `${args.start}-${args.end}` : '-'}  sort=${args.sort}  all-time=${args.allTime}  ` +
    `resume=${args.resume}  rebuild=${args.rebuild}  dry-run=${args.dryRun}  ` +
    `throttle=${throttleMs}ms`,
  );
  console.log(`total snapshots=${totalSnapshots}`);
  console.log('');

  const stats = emptyStats();
  if (args.allTime) await processAllTime(args, stats);
  for (const [index, { year, sort }] of snapshots.entries()) {
    await processSnapshot(year, sort, args, index + 1, totalSnapshots, stats);

    // Pause between snapshots — lib/tmdb.ts already handles in-call
    // 429/network retries with exponential backoff. The throttle here keeps
    // sustained call rate under TMDB's per-second cap.
    if (!args.dryRun && throttleMs > 0) {
      await sleep(throttleMs);
    }
  }

  console.log('');
  console.log('='.repeat(70));
  console.log(args.dryRun ? 'DRY-RUN SUMMARY' : 'BACKFILL SUMMARY');
  console.log('='.repeat(70));
  console.log(`Total snapshots:        ${totalSnapshots}`);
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
