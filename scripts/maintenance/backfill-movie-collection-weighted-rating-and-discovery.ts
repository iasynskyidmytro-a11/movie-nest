// Seeds `MovieCollection.weightedRating` and creates the MovieCollection rows
// that `MediaItem.collectionJson` references but that do not exist yet:
//   Part A: every live row (tmdbDeletedAt IS NULL) is re-fetched and written only
//           if the mapped row differs (otherwise syncedAt stays untouched).
//   Part B: referenced ids with no row at all are fetched and created.
// The rating needs vote counts from the raw TMDb parts, which the cached
// partsJson drops, hence one /collection/{id} call per row. Reruns are safe and
// re-probe every live row, so a rerun also repairs drift after a formula change.
//
// Fail-closed CLI; run with npx tsx, not `npm run` (npm can drop the flags):
//   npx tsx scripts/maintenance/backfill-movie-collection-weighted-rating-and-discovery.ts
//     (no flags)          dry run: counts + estimate, no TMDb, no writes
//     --commit            execute
//     --commit --limit=N  at most N rows, Part A first, then Part B
// Sequential, no retries: a failed row is logged and skipped. Exit code 1 only
// for a global failure or invalid flag values.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { createPrismaClient } from '../../lib/create-prisma-client';
import { getCollectionWithRefresh } from '../../lib/movie-collection-service';
import { runTmdbInBackground } from '../../lib/tmdb';

const prisma = createPrismaClient({ log: ['warn', 'error'] });

// Rough estimate inputs for dry-run output.
const TMDB_REQUESTS_PER_COLLECTION = 1; // single /collection/{id} call per row
const EST_SECONDS_PER_COLLECTION = 1;

/** Parse a `--name=value` numeric flag. Returns null if absent, NaN if malformed. */
function parseNumFlag(name: string): number | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return null;
  return Number(hit.slice(prefix.length));
}

type LoopOutcome =
  | 'updated'
  | 'created'
  | 'unchanged'     // Part A only — TMDb row equals cached row, no write
  | 'soft_deleted'  // Part A only — TMDb 404 on row that existed
  | 'no_row_404'    // Part B only — TMDb 404 on a brand-new id (no row to soft-delete)
  | 'failed';

// Per-row adapter over `getCollectionWithRefresh`: force a refresh (re-probing is
// the point), allow soft-deleted rows so a new 404 is reported as its own outcome
// rather than `not_found`, and skip the write when TMDb returned identical data,
// so syncedAt stays untouched.
async function processOne(id: number): Promise<{ outcome: LoopOutcome; reason?: string }> {
  try {
    const r = await getCollectionWithRefresh(id, {
      forceRefresh:         true,
      allowSoftDeleted:     true,
      skipWriteIfUnchanged: true,
    });
    if (r.kind === 'live') {
      if (r.outcome === 'kept') {
        return { outcome: 'failed', reason: "TMDb's answer could not be read, the stored row is kept" };
      }
      // `cached_fresh` is unreachable under forceRefresh:true (the cache
      // short-circuit is bypassed); treat defensively as a no-op outcome
      // if it ever surfaces, e.g. clock-skew weirdness.
      return { outcome: r.outcome === 'cached_fresh' ? 'unchanged' : r.outcome };
    }
    if (r.kind === 'soft_deleted') {
      // `cached_soft_deleted` is unreachable under forceRefresh:true for
      // the same reason. `just_soft_deleted` is the Part A 404 path.
      return { outcome: 'soft_deleted' };
    }
    return { outcome: 'no_row_404' };
  } catch (err) {
    return {
      outcome: 'failed',
      reason:  err instanceof Error ? err.message : String(err),
    };
  }
}

async function main() {
  const commit = process.argv.includes('--commit');
  const limit = parseNumFlag('limit');

  if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) {
    console.error('[backfill-collection] --limit must be a positive integer.');
    process.exitCode = 1;
    return;
  }

  // ── Part A: ALL live MovieCollection rows. The service re-fetches
  // each and diff-suppresses the upsert when TMDb returns identical
  // data. Soft-deleted rows are excluded; their tombstone is intentional. ──
  const livePartARows = await prisma.movieCollection.findMany({
    where:   { tmdbDeletedAt: null },
    select:  { id: true },
    orderBy: { id: 'asc' },
  });
  const partAIds = livePartARows.map((c) => c.id);

  // ── Part B: distinct collection ids from MediaItem refs that have no
  // MovieCollection row at all.
  const refRows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`
    SELECT DISTINCT ("collectionJson"->>'id') AS id
    FROM "MediaItem"
    WHERE "collectionJson" IS NOT NULL
      AND "collectionJson"->>'id' IS NOT NULL
  `);
  const referencedIds = refRows
    .map((r) => Number(r.id))
    .filter((n) => Number.isFinite(n) && n > 0);

  // A soft-deleted row counts as known: re-creating it would resurrect a
  // collection that is gone upstream; its tombstone stays.
  const knownRows = await prisma.movieCollection.findMany({
    where:  { id: { in: referencedIds } },
    select: { id: true },
  });
  const knownIdSet = new Set(knownRows.map((r) => r.id));
  const partBIds = referencedIds.filter((id) => !knownIdSet.has(id));

  // ── Distribute --limit across Part A then Part B (A first because it's
  // the bigger "fix existing" win) ──
  let partAScheduled = partAIds;
  let partBScheduled = partBIds;
  if (limit !== null) {
    if (partAIds.length >= limit) {
      partAScheduled = partAIds.slice(0, limit);
      partBScheduled = [];
    } else {
      const remaining = limit - partAIds.length;
      partBScheduled = partBIds.slice(0, remaining);
    }
  }

  const totalOps = partAScheduled.length + partBScheduled.length;
  const estCalls = totalOps * TMDB_REQUESTS_PER_COLLECTION;
  const estMin = Math.ceil((totalOps * EST_SECONDS_PER_COLLECTION) / 60);
  const filterDesc = limit !== null ? `limit ${limit}` : 'none';

  if (!commit) {
    console.log('[backfill-collection] DRY RUN — no TMDb calls, no writes.');
    console.log(`  Live MovieCollection rows (tmdbDeletedAt IS NULL):  ${livePartARows.length}`);
    console.log('  --- Part A (ALL live rows — refresh + diff, write only if changed) ---');
    console.log(`    Live rows to re-probe:                ${partAIds.length}`);
    console.log(`    Scheduled this run:                   ${partAScheduled.length}`);
    console.log('  --- Part B (MediaItem refs missing MovieCollection) ---');
    console.log(`    Distinct referenced collection ids:   ${referencedIds.length}`);
    console.log(`    Already known (skip):                 ${knownIdSet.size}`);
    console.log(`    Missing — to discover:                ${partBIds.length}`);
    console.log(`    Scheduled this run:                   ${partBScheduled.length}`);
    console.log('  --- Aggregate ---');
    console.log(`    Active filter:                        ${filterDesc}`);
    console.log(`    Total ops this run (A + B):           ${totalOps}`);
    console.log(`    Est. TMDb requests:                   ~${estCalls} (1 per collection)`);
    console.log(`    Est. runtime:                         ~${estMin} min (sequential, rough)`);
    console.log('    Rows written:                         0 (dry run)');
    console.log('');
    console.log('  Note: re-runs re-probe ALL live rows (safe-repair mode) —');
    console.log('        TMDb cost stays constant across runs; writes only happen on drift.');
    console.log('  To execute: add --commit (optionally with --limit=N).');
    return;
  }

  console.log(
    `[backfill-collection] COMMIT — filters: ${filterDesc} — ` +
      `Part A: ${partAScheduled.length} refresh, Part B: ${partBScheduled.length} create — ` +
      `sequential, no concurrency…\n`,
  );
  const startedAt = Date.now();
  let updated = 0;
  let created = 0;
  let unchanged = 0;
  let softDeleted = 0;
  let no_row_404 = 0;
  let failed = 0;
  const failedIds: number[] = [];

  for (let i = 0; i < partAScheduled.length; i++) {
    const id = partAScheduled[i];
    const tag = `[A ${i + 1}/${partAScheduled.length}]`;
    const r = await processOne(id);
    if (r.outcome === 'updated') {
      updated++;
      console.log(`  ${tag} refreshed collection ${id}`);
    } else if (r.outcome === 'unchanged') {
      unchanged++;
      console.log(`  ${tag} unchanged ${id} — no write`);
    } else if (r.outcome === 'created') {
      // Unexpected for Part A (row existed) — race with another writer.
      created++;
      console.log(`  ${tag} created (unexpected race) ${id}`);
    } else if (r.outcome === 'soft_deleted') {
      softDeleted++;
      console.log(`  ${tag} soft-deleted collection ${id} — TMDb 404`);
    } else if (r.outcome === 'no_row_404') {
      // Also unexpected for Part A. Row vanished between SELECT and fetch.
      failed++;
      failedIds.push(id);
      console.warn(`  ${tag} row vanished between query + fetch ${id}`);
    } else {
      failed++;
      failedIds.push(id);
      console.error(`  ${tag} FAILED collection ${id}: ${r.reason}`);
    }
  }

  for (let i = 0; i < partBScheduled.length; i++) {
    const id = partBScheduled[i];
    const tag = `[B ${i + 1}/${partBScheduled.length}]`;
    const r = await processOne(id);
    if (r.outcome === 'created') {
      created++;
      console.log(`  ${tag} created collection ${id}`);
    } else if (r.outcome === 'updated') {
      // Race: another writer (modal open, lazy-fetch trigger) created it
      // between our SELECT and the service's findUnique. Benign.
      updated++;
      console.log(`  ${tag} updated (race) ${id}`);
    } else if (r.outcome === 'no_row_404') {
      no_row_404++;
      console.warn(`  ${tag} TMDb 404 on never-cached id ${id} — skipped (no tombstone written)`);
    } else if (r.outcome === 'unchanged') {
      // Shouldn't happen for Part B (no existing row → diff check skipped),
      // but could surface in the race above if another writer's upsert
      // resulted in field-identical data. Benign.
      unchanged++;
      console.warn(`  ${tag} unchanged (race-induced) ${id}`);
    } else if (r.outcome === 'soft_deleted') {
      // Shouldn't happen for Part B (no existing row → service takes the
      // no_row_404 branch for TMDb 404). Could surface under the race
      // above if another writer's upsert was followed by a TMDb 404; benign.
      softDeleted++;
      console.warn(`  ${tag} soft-deleted (race-induced) ${id}`);
    } else {
      failed++;
      failedIds.push(id);
      console.error(`  ${tag} FAILED collection ${id}: ${r.reason}`);
    }
  }

  const durationMin = ((Date.now() - startedAt) / 60000).toFixed(1);
  console.log('');
  console.log('[backfill-collection] done.');
  console.log(`  scheduled:     ${totalOps}`);
  console.log(`  updated:       ${updated}   (TMDb data differed from cache)`);
  console.log(`  unchanged:     ${unchanged}   (TMDb data identical — no write)`);
  console.log(`  created:       ${created}`);
  console.log(`  soft-deleted:  ${softDeleted}   (TMDb 404 on row that existed)`);
  console.log(`  no_row_404:    ${no_row_404}   (TMDb 404 on never-cached id; no write)`);
  console.log(`  failed:        ${failed}`);
  console.log(`  duration:      ${durationMin} min`);
  if (failed > 0) {
    const sample = failedIds.slice(0, 20).join(', ');
    console.log(`  failed ids (first 20): ${sample}${failedIds.length > 20 ? '…' : ''}`);
  }
}

runTmdbInBackground(main)
  .catch((err: unknown) => {
    console.error('[backfill-collection] fatal:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
