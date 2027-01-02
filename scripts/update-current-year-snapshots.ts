// Refreshes the ranking snapshots of the current year (optionally also the
// previous one), for a monthly cron: new releases enter TMDB and vote counts of
// recent titles change. Not a backfill: for the 1870→present sweep use
// `scripts/backfill-top-movie-rankings.ts`.
//
// Usage:
//   npm run refresh:rankings
//   npm run refresh:rankings -- --year=2025
//   npm run refresh:rankings -- --include-previous-year

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { buildYearSnapshot, type RankingSort } from '../lib/ranking-service';
import { FIRST_MOVIE_YEAR } from '../lib/ranking-rules';
import { runTmdbInBackground } from '../lib/tmdb';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

const SORTS: RankingSort[] = ['rating', 'revenue'];

interface CliArgs {
  year:                number;
  includePreviousYear: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    year:                new Date().getFullYear(),
    includePreviousYear: false,
  };

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npx tsx scripts/update-current-year-snapshots.ts ' +
        '[--year=YYYY] [--include-previous-year]',
      );
      process.exit(0);
    } else if (arg.startsWith('--year=')) {
      const raw = arg.slice('--year='.length);
      const v = parseInt(raw, 10);
      if (!Number.isInteger(v) || !/^\d{4}$/.test(raw)) {
        throw new Error(`Invalid --year value: "${raw}" (expected 4-digit year)`);
      }
      out.year = v;
    } else if (arg === '--include-previous-year') {
      out.includePreviousYear = true;
    } else {
      throw new Error(`Unknown argument: "${arg}"`);
    }
  }

  return out;
}

// How many snapshots failed: one that fails keeps its old rows and does not hold
// up the others.
async function refreshYear(year: number): Promise<number> {
  console.log('Refreshing ranking snapshots:', year);

  let failed = 0;
  for (const sort of SORTS) {
    if (sort === 'rating' && year < FIRST_MOVIE_YEAR.rating) continue;
    try {
      const result = await buildYearSnapshot({ year, mediaType: 'movie', sort });
      if (result.skipped) {
        console.log(`  ${year} ${sort} → empty dataset (no rows written)`);
      } else {
        console.log(`  ${year} ${sort} → candidates=${result.candidates} inserted=${result.inserted}`);
      }
    } catch (err) {
      console.error(`[ERROR] ${year} ${sort} failed: ${err instanceof Error ? err.message : String(err)}`);
      failed++;
    }
  }

  console.log('Finished refreshing ranking snapshots:', year);
  return failed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const years: number[] = [args.year];
  if (args.includePreviousYear) {
    years.push(args.year - 1);
  }

  let failed = 0;
  for (const year of years) {
    failed += await refreshYear(year);
  }

  console.log(`Snapshots refreshed for year: ${args.year}, failed: ${failed}`);
  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

runTmdbInBackground(main).catch(async (e: unknown) => {
  console.error('Ranking refresh failed:', e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exit(1);
});
