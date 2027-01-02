// Loads the titles that the tops need and the catalogue does not hold, one call of
// lib/ranking-service.ts loadRankingTitles for each period: all time, the release
// years of movies and the decades of series. The tops that have no snapshot are read
// from MediaItem, and a title that is not there is missing in them without a sign.
//
// Run it before the snapshots are built (backfill-top-movie-rankings.ts): the vote
// floors of the years are worked out from the catalogue.
//
// Never touches UserMedia and TopMovieRanking. Idempotent. A run that ends with
// "Added: 0" and no failure has shown that every title of TMDb's lists has a row, and
// no more: a row that is marked as deleted, or whose release date is missing or of
// another period, counts as held and is in no top of the period. Such a row takes a
// refresh (refresh-media-item.ts).
//
// Usage:
//   npx tsx scripts/load-ranking-titles.ts \
//     [--type=movie|tv] [--period=all-time|1994]
// --period: one period only; for series the start of a decade.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../lib/create-prisma-client';
import { SUPPORTED_DECADES } from '../lib/decade';
import { FIRST_MOVIE_YEAR } from '../lib/ranking-rules';
import { loadRankingTitles } from '../lib/ranking-service';
import { runTmdbInBackground } from '../lib/tmdb';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

interface Period {
  mediaType: 'movie' | 'tv';
  year:      number | null;   // null - all time
}

function allPeriods(): Period[] {
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: currentYear - FIRST_MOVIE_YEAR.votes + 1 }, (_, i) => FIRST_MOVIE_YEAR.votes + i);
  return [
    ...[null, ...years].map((year) => ({ mediaType: 'movie' as const, year })),
    ...[null, ...SUPPORTED_DECADES].map((year) => ({ mediaType: 'tv' as const, year })),
  ];
}

function parseArgs(argv: string[]): Period[] {
  let periods = allPeriods();
  for (const arg of argv) {
    if (arg === '--type=movie' || arg === '--type=tv') {
      periods = periods.filter((p) => p.mediaType === arg.slice('--type='.length));
    } else if (arg.startsWith('--period=')) {
      const raw = arg.slice('--period='.length);
      periods = periods.filter((p) => String(p.year ?? 'all-time') === raw);
    } else {
      throw new Error(`Unknown argument: "${arg}"`);
    }
  }
  if (periods.length === 0) throw new Error('There is no top of such a period');
  return periods;
}

async function main() {
  const periods = parseArgs(process.argv.slice(2));
  const total = { listed: 0, added: 0, failed: 0 };
  let failedPeriods = 0;

  for (const [index, period] of periods.entries()) {
    const name = `${period.mediaType} ${period.year ?? 'all time'}`;
    try {
      const result = await loadRankingTitles(period);
      console.log(`${index + 1} / ${periods.length}  ${name}: listed=${result.listed} added=${result.added} failed=${result.failed}`);
      total.listed += result.listed;
      total.added  += result.added;
      total.failed += result.failed;
    } catch (err) {
      console.error(`[ERROR] ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
      failedPeriods++;
    }
  }

  console.log('');
  console.log(`Listed:             ${total.listed}`);
  console.log(`Added:              ${total.added}`);
  console.log(`Titles not loaded:  ${total.failed}`);
  console.log(`Periods failed:     ${failedPeriods}`);

  await prisma.$disconnect();
  process.exit(failedPeriods + total.failed > 0 ? 1 : 0);
}

runTmdbInBackground(main).catch(async (e: unknown) => {
  console.error('Fatal:', e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exit(2);
});
