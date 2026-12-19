// Refetches TMDB details for every MediaItem and re-applies the cast
// (`MediaItem.actors`, capped by `MAX_CAST_PER_MEDIA`) and, for TV, all
// creators (`MediaItem.director`). Idempotent; pages by `MediaItem.id`, so a
// crashed run resumes with `--start-id <last-processed-id>`.
//
// Usage:
//   npx tsx scripts/backfill-cast-and-creators.ts [--dry-run]
//                                                 [--start-id <cuid>]
//                                                 [--limit N]
//                                                 [--media-type movie|tv]
//
// --dry-run fetches from TMDB but writes nothing; it lists the rows whose
// `actors` / `director` would change (the first 10 with values).
// 250ms between items (~4 req/s): about 21 min per 5K rows.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { PrismaClient, type MediaItem } from '@prisma/client';
import { getMovieDetails, getTVDetails } from '../lib/tmdb';
import { isTVDetails, refreshCastAndCreators } from '../lib/media-item-service';
import { joinPeopleNames } from '../lib/people-names';
import type { TmdbMovieDetails, TmdbTVDetails } from '../types/tmdb';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

// ─── CLI ──────────────────────────────────────────────────────────────────────

interface CliArgs {
  dryRun:    boolean;
  startId:   string | null;
  limit:     number | null;
  mediaType: 'movie' | 'tv' | null;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    dryRun:    false,
    startId:   null,
    limit:     null,
    mediaType: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      out.dryRun = true;
    } else if (arg === '--start-id') {
      const v = argv[++i];
      if (typeof v === 'string' && v.length > 0) out.startId = v;
    } else if (arg === '--limit') {
      const v = parseInt(argv[++i], 10);
      if (Number.isInteger(v) && v > 0) out.limit = v;
    } else if (arg === '--media-type') {
      const v = argv[++i];
      if (v === 'movie' || v === 'tv') out.mediaType = v;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npx tsx scripts/backfill-cast-and-creators.ts ' +
        '[--dry-run] [--start-id <cuid>] [--limit N] [--media-type movie|tv]',
      );
      process.exit(0);
    }
  }
  return out;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// Single retry on transient TMDB / network errors. Same pattern as
// scripts/backfill-top-revenue-movies-by-year.ts.
async function withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const transient = /\b5\d\d\b|429|network|timeout|ECONN|EAI_AGAIN/i.test(msg);
    if (!transient) throw err;
    console.warn(`  ${label} — transient error, retrying: ${msg}`);
    await sleep(1000);
    return await fn();
  }
}

// Approximation of refreshCastAndCreators's diff for dry-run output.
// Skips the `uniqueNamesInOrder` dedup pass — close enough for a "would
// it change?" preview without re-implementing the full helper.
function predictPatch(row: MediaItem, details: TmdbMovieDetails | TmdbTVDetails): Record<string, string> {
  const cast = isTVDetails(details, row.mediaType)
    ? (details?.aggregate_credits?.cast ?? [])
    : (details?.credits?.cast ?? []);
  const newActors = joinPeopleNames(cast
    .slice(0, 10)
    .map((c) => c?.name)
    .filter((n) => typeof n === 'string'));

  const patch: Record<string, string> = {};
  if (newActors !== row.actors) patch.actors = newActors;

  if (isTVDetails(details, row.mediaType)) {
    const newDirector = joinPeopleNames((details?.created_by ?? [])
      .map((c) => c?.name)
      .filter((n) => typeof n === 'string' && n.length > 0));
    if ((newDirector || null) !== (row.director || null)) {
      patch.director = newDirector;
    }
  }

  return patch;
}

// ─── Stats / progress ─────────────────────────────────────────────────────────

interface Stats {
  scanned:    number;
  updated:    number;
  unchanged:  number;
  tmdb404:    number;
  errored:    number;
  lastId:     string | null;
}

function emptyStats(): Stats {
  return { scanned: 0, updated: 0, unchanged: 0, tmdb404: 0, errored: 0, lastId: null };
}

function logStats(stats: Stats, prefix = '') {
  console.log(
    `${prefix}scanned=${stats.scanned} updated=${stats.updated} ` +
    `unchanged=${stats.unchanged} tmdb404=${stats.tmdb404} ` +
    `errored=${stats.errored}` +
    (stats.lastId ? ` lastId=${stats.lastId}` : ''),
  );
}

// ─── Main loop ────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(
    `[backfill-cast-and-creators] starting — ` +
    `dryRun=${args.dryRun} startId=${args.startId ?? '(begin)'} ` +
    `limit=${args.limit ?? '(all)'} mediaType=${args.mediaType ?? '(both)'}`,
  );

  const stats = emptyStats();
  let cursor: string | null = args.startId;
  const sampleDryRunDiffs: Array<{ id: string; tmdbId: number; mediaType: string; patch: Record<string, string> }> = [];

  // Graceful shutdown — print enough info to resume.
  process.on('SIGINT', () => {
    console.log('\n[backfill-cast-and-creators] received SIGINT — current state:');
    logStats(stats);
    if (stats.lastId) {
      console.log(`  resume next time with: --start-id ${stats.lastId}`);
    }
    void prisma.$disconnect().finally(() => process.exit(130));
  });

  const PAGE_SIZE = 100;

  outer: while (true) {
    const rows: MediaItem[] = await prisma.mediaItem.findMany({
      where:   args.mediaType ? { mediaType: args.mediaType } : undefined,
      orderBy: { id: 'asc' },
      take:    PAGE_SIZE,
      cursor:  cursor ? { id: cursor } : undefined,
      skip:    cursor ? 1 : 0,
    });

    if (rows.length === 0) break;

    for (const row of rows) {
      if (args.limit !== null && stats.scanned >= args.limit) break outer;

      stats.scanned++;
      stats.lastId = row.id;

      const idx = stats.scanned;
      const prefix = `[${idx}] tmdbId=${row.tmdbId} type=${row.mediaType}`;

      try {
        const details = await withRetry<TmdbMovieDetails | TmdbTVDetails>(
          () =>
            row.mediaType === 'tv'
              ? getTVDetails(row.tmdbId)
              : getMovieDetails(row.tmdbId),
          `${prefix} fetch`,
        );

        if (args.dryRun) {
          const patch = predictPatch(row, details);
          if (Object.keys(patch).length > 0) {
            stats.updated++;
            if (sampleDryRunDiffs.length < 10) {
              sampleDryRunDiffs.push({ id: row.id, tmdbId: row.tmdbId, mediaType: row.mediaType, patch });
            }
            console.log(`${prefix} would-update fields=${Object.keys(patch).join(',')}`);
          } else {
            stats.unchanged++;
          }
        } else {
          const result = await refreshCastAndCreators(row, details);
          if (result === 'updated') {
            stats.updated++;
            console.log(`${prefix} updated`);
          } else {
            stats.unchanged++;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/404/.test(msg)) {
          stats.tmdb404++;
          console.warn(`${prefix} tmdb 404 — skipping`);
        } else {
          stats.errored++;
          console.error(`${prefix} error: ${msg}`);
        }
      }

      // TMDB rate-limit courtesy. 4 req/s sustained; combined with retries
      // this stays well under the 40-per-10s ceiling even on a saturated run.
      await sleep(250);
    }

    cursor = rows[rows.length - 1].id;

    // Periodic progress beat between pages.
    logStats(stats, '  ');
  }

  console.log('[backfill-cast-and-creators] done.');
  logStats(stats, '  final: ');
  if (args.dryRun && sampleDryRunDiffs.length > 0) {
    console.log('\n  sample of would-update rows (first 10):');
    for (const d of sampleDryRunDiffs) {
      console.log(`    ${d.mediaType} tmdbId=${d.tmdbId}`);
      for (const [field, value] of Object.entries(d.patch)) {
        const preview = value.length > 80 ? value.slice(0, 77) + '...' : value;
        console.log(`      ${field}: ${preview || '(empty)'}`);
      }
    }
  }
}

main()
  .catch((err: unknown) => {
    console.error('[backfill-cast-and-creators] fatal:', err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
