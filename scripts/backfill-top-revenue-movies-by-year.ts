// Preloads the top-grossing movies of each release year (TMDb /discover/movie,
// revenue.desc) into the shared MediaItem catalog. A missing row is created; an
// existing row only gets its empty technical fields filled (revenue, budget,
// runtime, rating, votes, trailer), never title, credits, genres, posters or
// dates. Never touches UserMedia. Idempotent: a rerun does only the discover
// calls plus one lookup per row.
//
// Usage:
//   npx tsx scripts/backfill-top-revenue-movies-by-year.ts \
//     [--start 1930] [--end 2026] [--per-year 10] [--dry-run]
// --end defaults to the current year. --dry-run calls TMDb only for discover
// and estimates created/enriched/skipped from the DB; nothing is written.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { Prisma, type MediaItem } from '@prisma/client';
import { AdultTitleError, isMarkedAdult } from '../lib/adult-content';
import { createPrismaClient } from '../lib/create-prisma-client';
import { discoverMoviesByYear, runTmdbInBackground } from '../lib/tmdb';
import {
  getOrCreateMediaItem,
  enrichExistingMediaItem,
} from '../lib/media-item-service';
import type { TmdbList, TmdbListItem } from '../types/tmdb';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

interface CliArgs {
  start:   number;
  end:     number;
  perYear: number;
  dryRun:  boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const currentYear = new Date().getFullYear();
  const out: CliArgs = {
    start:   1930,
    end:     currentYear,
    perYear: 10,
    dryRun:  false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--start') {
      const v = parseInt(argv[++i], 10);
      if (Number.isInteger(v)) out.start = v;
    } else if (arg === '--end') {
      const v = parseInt(argv[++i], 10);
      if (Number.isInteger(v)) out.end = v;
    } else if (arg === '--per-year') {
      const v = parseInt(argv[++i], 10);
      if (Number.isInteger(v) && v > 0) out.perYear = v;
    } else if (arg === '--dry-run') {
      out.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npx tsx scripts/backfill-top-revenue-movies-by-year.ts ' +
        '[--start 1930] [--end ' + currentYear + '] [--per-year 10] [--dry-run]',
      );
      process.exit(0);
    }
  }
  if (out.end < out.start) {
    throw new Error(`--end (${out.end}) must be >= --start (${out.start})`);
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// One more try when the database ran out of time: no free connection in the
// pool, or a statement over a limit that the database or DATABASE_URL sets (the
// app sets none for a script). An error of TMDb is never retried here:
// lib/tmdb.ts has done that within its time limit.
async function retryDatabaseTimeout<T>(fn: () => Promise<T>, label: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const fromDatabase =
      err instanceof Prisma.PrismaClientKnownRequestError ||
      err instanceof Prisma.PrismaClientUnknownRequestError;
    if (!fromDatabase || !/timeout/i.test(err.message)) throw err;
    console.warn(`  ${label} — database timeout, retrying: ${err.message}`);
    await sleep(500);
    return await fn();
  }
}

// "Would enrich?" predicate for dry-run mode — mirrors enrichExistingMediaItem's
// whitelist. If any of these is NULL on the existing row (the rating and the
// votes: both), a real run would produce a non-empty patch and write 'updated'.
function wouldEnrich(existing: MediaItem): boolean {
  return (
    existing.revenue       == null ||
    existing.budget        == null ||
    existing.runtime       == null ||
    existing.trailerKey    == null ||
    (existing.tmdbRating == null && existing.tmdbVoteCount == null)
  );
}

interface Stats {
  candidates: number;
  created:    number;
  enriched:   number;
  skipped:    number;
  failed:     number;
}

function emptyStats(): Stats {
  return { candidates: 0, created: 0, enriched: 0, skipped: 0, failed: 0 };
}

async function processYear(year: number, args: CliArgs, stats: Stats) {
  const yearStats = emptyStats();
  let discover: TmdbList<TmdbListItem>;
  try {
    discover = await discoverMoviesByYear({ year, sort: 'revenue' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[${year}] discover FAILED: ${msg}`);
    stats.failed++;
    return;
  }

  const results = Array.isArray(discover?.results) ? discover.results : [];
  const top = results.slice(0, args.perYear);
  yearStats.candidates = top.length;
  stats.candidates += top.length;

  for (const r of top) {
    const tmdbId = typeof r?.id === 'number' ? r.id : null;
    if (tmdbId == null) {
      yearStats.failed++;
      stats.failed++;
      continue;
    }
    const title = typeof r?.title === 'string' ? r.title : '<unknown>';

    try {
      const existing = await prisma.mediaItem.findUnique({
        where: { tmdbId_mediaType: { tmdbId, mediaType: 'movie' } },
      });

      if (!existing && isMarkedAdult(r)) throw new AdultTitleError('movie', tmdbId);

      if (!existing) {
        if (args.dryRun) {
          console.log(`  [${year}] would create  tmdb-${tmdbId} "${title}"`);
          yearStats.created++;
          stats.created++;
        } else {
          await retryDatabaseTimeout(
            () => getOrCreateMediaItem(tmdbId, 'movie'),
            `create ${tmdbId}`,
          );
          console.log(`  [${year}] CREATED       tmdb-${tmdbId} "${title}"`);
          yearStats.created++;
          stats.created++;
        }
      } else if (args.dryRun) {
        // Estimate without another TMDb call, from the local row's null
        // fields only: a real run may still skip if TMDb has no value either.
        if (wouldEnrich(existing)) {
          console.log(`  [${year}] would enrich  tmdb-${tmdbId} "${existing.title}"`);
          yearStats.enriched++;
          stats.enriched++;
        } else {
          yearStats.skipped++;
          stats.skipped++;
        }
      } else {
        const result = await retryDatabaseTimeout(
          () => enrichExistingMediaItem(tmdbId, 'movie'),
          `enrich ${tmdbId}`,
        );
        if (result === 'updated') {
          console.log(`  [${year}] ENRICHED      tmdb-${tmdbId} "${existing.title}"`);
          yearStats.enriched++;
          stats.enriched++;
        } else if (result === 'skipped') {
          yearStats.skipped++;
          stats.skipped++;
        } else {
          // 'not_found' shouldn't happen here — we just read it. If it does
          // (e.g., concurrent delete), fall through as a failure.
          console.warn(`  [${year}] not_found     tmdb-${tmdbId} "${title}" (race?)`);
          yearStats.failed++;
          stats.failed++;
        }
      }
    } catch (err) {
      if (err instanceof AdultTitleError) {
        console.log(`  [${year}] SKIPPED       tmdb-${tmdbId} (adult)`);
        yearStats.skipped++;
        stats.skipped++;
        await sleep(100);
        continue;
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  [${year}] FAILED        tmdb-${tmdbId} "${title}": ${msg}`);
      yearStats.failed++;
      stats.failed++;
    }

    // Small breather between TMDb calls. Sequential + 100ms is well under any
    // rate cap.
    await sleep(100);
  }

  console.log(
    `[${year}] candidates=${yearStats.candidates} created=${yearStats.created} ` +
    `enriched=${yearStats.enriched} skipped=${yearStats.skipped} failed=${yearStats.failed}`,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const yearsTotal = args.end - args.start + 1;

  console.log('='.repeat(70));
  console.log('BACKFILL: top revenue movies by year');
  console.log('='.repeat(70));
  console.log(
    `range=${args.start}-${args.end}  per-year=${args.perYear}  ` +
    `dry-run=${args.dryRun}  years=${yearsTotal}`,
  );
  console.log('');

  const stats = emptyStats();
  for (let year = args.start; year <= args.end; year++) {
    await processYear(year, args, stats);
  }

  console.log('');
  console.log('='.repeat(70));
  console.log(args.dryRun ? 'DRY-RUN SUMMARY' : 'BACKFILL SUMMARY');
  console.log('='.repeat(70));
  console.log(`Years processed:    ${yearsTotal}`);
  console.log(`Total candidates:   ${stats.candidates}`);
  console.log(`${args.dryRun ? 'Would create:       ' : 'Created:            '}${stats.created}`);
  console.log(`${args.dryRun ? 'Would enrich:       ' : 'Enriched:           '}${stats.enriched}`);
  console.log(`${args.dryRun ? 'Would skip:         ' : 'Skipped:            '}${stats.skipped}`);
  console.log(`Failed:             ${stats.failed}`);

  await prisma.$disconnect();
  process.exit(stats.failed > 0 ? 1 : 0);
}

runTmdbInBackground(main).catch(async (e: unknown) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(2);
});
