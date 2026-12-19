// Backfills `MediaItem.collectionJson` (TMDb `belongs_to_collection`) for movies
// cached before the mapper stored it; new and cron-refreshed rows get it anyway.
// Each movie goes through refreshMediaItem(tmdbId, 'movie'): no own sync logic.
//
// A full run is ~213k movies × 3 TMDb requests (hours) and a NULL collection only
// hides the Franchise row, so the CLI is fail-closed: without --commit it is a
// dry run (counts only), and --commit needs a scope flag. Run with npx tsx, not
// `npm run` (npm can drop the flags):
//   npx tsx scripts/maintenance/backfill-media-item-collection.ts --commit --limit=500
//     --limit=N        N movies, highest vote count first
//     --all            every cached movie
//     --tmdbId=N       one movie, with full failure diagnostics
//     --skip-existing  only rows whose collectionJson is still NULL
//
// Sequential, no retries: a failed movie is logged and skipped. Exit code 1 only
// for a global failure or a refused invocation.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { Prisma, PrismaClient } from '@prisma/client';
import { refreshMediaItem } from '../../lib/media-item-service';
import { TmdbHttpError } from '../../lib/tmdb';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

// refreshMediaItem issues 3 TMDb requests per movie (getMovieDetails +
// getMovieVideos + fetchMediaImages, run in parallel), then a single
// transaction-less update. Used only for the dry-run estimate.
const TMDB_REQUESTS_PER_MOVIE = 3;
const EST_SECONDS_PER_MOVIE = 1;

/** Parse a `--name=value` numeric flag. Returns null if absent, NaN if malformed. */
function parseNumFlag(name: string): number | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return null;
  return Number(hit.slice(prefix.length));
}

// Per-failure diagnostics for bulk and --tmdbId runs: enough to tell the failing
// layer (TMDb / mapper / DB / parser / network) without cluttering the success log.
function logFailureDetail(
  iteration: number,
  totalSelected: number,
  row: { id: string; tmdbId: number; title: string | null },
  err: unknown,
) {
  console.error('');
  console.error('[FAILED]');
  console.error(`  iteration:    ${iteration}/${totalSelected}`);
  console.error(`  dbId:         ${row.id}`);
  console.error(`  tmdbId:       ${row.tmdbId}`);
  console.error(`  title:        ${row.title ?? '(no title)'}`);
  if (err instanceof Error) {
    console.error(`  errorName:    ${err.name}`);
    console.error(`  errorMessage: ${err.message}`);
    if (err instanceof TmdbHttpError) {
      console.error(`  tmdbStatus:   ${err.status}`);
    }
    const cause = (err as { cause?: unknown }).cause;
    if (cause !== undefined) {
      console.error(`  cause:        ${cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)}`);
    }
    if (err.stack) {
      const stackLines = err.stack.split('\n').slice(0, 10);
      console.error('  stack:');
      for (const line of stackLines) console.error(`    ${line}`);
    }
  } else {
    console.error(`  errorName:    (non-Error throw)`);
    console.error(`  raw:          ${String(err)}`);
  }
  console.error('');
}

async function main() {
  const commit = process.argv.includes('--commit');
  const all = process.argv.includes('--all');
  const limit = parseNumFlag('limit');
  // --tmdbId=N: one movie with full diagnostics; it is a scope on its own.
  const tmdbIdFlag = parseNumFlag('tmdbId');
  // --skip-existing: only rows with `collectionJson IS NULL`, for resuming.
  // NULL also means "in no collection", so those movies stay NULL and are
  // refreshed again on every run - an accepted cost. Ignored with --tmdbId.
  const skipExisting = process.argv.includes('--skip-existing');

  // ── Validate flag values ──
  if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) {
    console.error('[backfill-collection] --limit must be a positive integer.');
    process.exitCode = 1;
    return;
  }
  if (tmdbIdFlag !== null && (!Number.isInteger(tmdbIdFlag) || tmdbIdFlag <= 0)) {
    console.error('[backfill-collection] --tmdbId must be a positive integer.');
    process.exitCode = 1;
    return;
  }

  const hasScope = all || limit !== null || tmdbIdFlag !== null;

  // ── Fail-closed: --commit without an explicit scope is refused ──
  if (commit && !hasScope) {
    console.error(
      '[backfill-collection] Refusing to run full backfill without ' +
        '--all, --limit=N, or --tmdbId=N',
    );
    process.exitCode = 1;
    return;
  }

  // ── Selection ──
  // --tmdbId=N: exactly that row, no ordering, --skip-existing ignored.
  // Otherwise movies by vote count desc, NULLS LAST, so --limit hits the
  // highest-value rows first. Prisma.DbNull matches a SQL NULL Json field.
  const totalInDb = await prisma.mediaItem.count({
    where: { mediaType: 'movie' },
  });
  const alreadyProcessed = await prisma.mediaItem.count({
    where: { mediaType: 'movie', collectionJson: { not: Prisma.DbNull } },
  });
  const remaining = totalInDb - alreadyProcessed;

  const bulkWhere: Prisma.MediaItemWhereInput = {
    mediaType: 'movie',
    ...(skipExisting ? { collectionJson: { equals: Prisma.DbNull } } : {}),
  };

  const movies = tmdbIdFlag !== null
    ? await prisma.mediaItem.findMany({
        where:  { mediaType: 'movie', tmdbId: tmdbIdFlag },
        select: { id: true, tmdbId: true, title: true },
      })
    : await prisma.mediaItem.findMany({
        where:  bulkWhere,
        select: { id: true, tmdbId: true, title: true },
        orderBy: [
          { tmdbVoteCount: { sort: 'desc', nulls: 'last' } },
          { id: 'asc' },
        ],
        ...(limit !== null ? { take: limit } : {}),
      });
  const selected = movies.length;

  if (tmdbIdFlag !== null && selected === 0) {
    console.error(
      `[backfill-collection] No movie MediaItem found with tmdbId=${tmdbIdFlag} ` +
        `(mediaType='movie'). Investigation cannot proceed.`,
    );
    process.exitCode = 1;
    return;
  }

  // ── Describe active filters ──
  const filterParts: string[] = [];
  if (tmdbIdFlag !== null) filterParts.push(`tmdbId=${tmdbIdFlag} (investigation)`);
  if (limit !== null) filterParts.push(`limit ${limit}`);
  if (all && limit === null && tmdbIdFlag === null) filterParts.push('--all');
  if (skipExisting && tmdbIdFlag === null) filterParts.push('skip-existing (collectionJson IS NULL)');
  const filterDesc = filterParts.length ? filterParts.join(', ') : 'none';

  // ── Dry run ──
  if (!commit) {
    const estCalls = selected * TMDB_REQUESTS_PER_MOVIE;
    const estMin = Math.ceil((selected * EST_SECONDS_PER_MOVIE) / 60);
    console.log('[backfill-collection] DRY RUN — no TMDb calls, no writes.');
    console.log(`  Total movie MediaItems in DB:    ${totalInDb}`);
    console.log(`  Already processed (collectionJson NOT NULL): ${alreadyProcessed}`);
    console.log(`  Remaining (collectionJson IS NULL):          ${remaining}`);
    console.log(`  Active filters:                  ${filterDesc}`);
    console.log(`  Selected movies:                 ${selected}`);
    console.log(
      `  Est. TMDb requests:              ~${estCalls} ` +
        `(3 per movie: details + videos + images)`,
    );
    console.log(`  Est. runtime:                    ~${estMin} min (sequential, rough)`);
    console.log('  Rows written:                    0 (dry run)');
    console.log('');
    console.log(
      '  To execute: add --commit with a scope flag (--all / --limit=N / --tmdbId=N).',
    );
    return;
  }

  // ── Commit mode ──
  console.log(
    `[backfill-collection] COMMIT — filters: ${filterDesc} — ` +
      `re-syncing ${selected} of ${totalInDb} movies sequentially…\n`,
  );
  const startedAt = Date.now();
  let success = 0;
  let softDeleted = 0;
  let notFound = 0;
  let failed = 0;
  const failedIds: number[] = [];

  for (let i = 0; i < selected; i++) {
    const row = movies[i];
    const { tmdbId, title } = row;
    try {
      const result = await refreshMediaItem(tmdbId, 'movie');
      if (result === 'updated') {
        success++;
        console.log(`  [${i + 1}/${selected}] refreshed movie ${tmdbId} (${title})`);
      } else if (result === 'deleted') {
        // TMDb 404 → refreshMediaItem soft-deleted the row. Counts toward
        // "the script handled it" — log the distinct outcome for the run
        // summary but don't treat as a failure.
        softDeleted++;
        console.log(`  [${i + 1}/${selected}] soft-deleted movie ${tmdbId} (${title}) — TMDb 404`);
      } else {
        // 'not_found' — row vanished between findMany and refresh (rare,
        // typically a concurrent delete). Not a TMDb error.
        notFound++;
        console.warn(`  [${i + 1}/${selected}] not_found movie ${tmdbId} (${title})`);
      }
    } catch (err) {
      // Continue on per-movie failure — one bad movie (TMDb 5xx, network,
      // Prisma) must not abort the whole backfill. Full diagnostic block
      // logged for offline triage.
      failed++;
      failedIds.push(tmdbId);
      logFailureDetail(i + 1, selected, row, err);
    }
  }

  const durationMin = ((Date.now() - startedAt) / 60000).toFixed(1);
  console.log('');
  console.log('[backfill-collection] done.');
  console.log(`  selected:      ${selected}`);
  console.log(`  refreshed:     ${success}`);
  console.log(`  soft-deleted:  ${softDeleted}   (TMDb 404 — title gone upstream)`);
  console.log(`  not_found:     ${notFound}      (row vanished between query + refresh)`);
  console.log(`  failed:        ${failed}`);
  console.log(`  duration:      ${durationMin} min`);
  if (failed > 0) {
    const sample = failedIds.slice(0, 20).join(', ');
    console.log(`  failed tmdbIds (first 20): ${sample}${failedIds.length > 20 ? '…' : ''}`);
  }
}

main()
  .catch((err: unknown) => {
    // Global failure only (initial query throws). Per-movie failures are
    // handled inside the loop and do not reach here.
    console.error('[backfill-collection] fatal:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
