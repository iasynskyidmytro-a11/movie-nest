// Backfills `PersonCredit.voteCount` (TMDb `combined_credits` vote_count) for
// people cached before the mapper (lib/person-cache.ts) stored it; new and
// re-synced people get it anyway. Each person goes through refreshPersonCache(),
// which rewrites all their PersonCredit rows: no own sync logic.
//
// A full run is ~64k people × 2 TMDb requests (~18h) and Known For falls back to
// voteAverage when voteCount is NULL, so the CLI is fail-closed: without
// --commit it is a dry run (counts only), and --commit needs a scope flag. Run
// with npx tsx, not `npm run` (npm can drop the flags):
//   npx tsx scripts/maintenance/backfill-person-credit-vote-count.ts --commit --limit=500
//     --limit=N            N people, highest popularity first
//     --min-popularity=N   only people with popularity >= N (applied before --limit)
//     --all                every cached person
//
// Sequential, no retries: a failed person is logged and skipped. Exit code 1 only
// for a global failure or a refused invocation.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { PrismaClient } from '@prisma/client';
import { refreshPersonCache } from '../../lib/person-cache';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

// refreshPersonCache issues 2 TMDb requests per person (getPersonDetails +
// getPersonCombinedCredits, run in parallel) then a delete + createMany.
// Used only for the dry-run estimate — rough, not a guarantee.
const TMDB_REQUESTS_PER_PERSON = 2;
const EST_SECONDS_PER_PERSON = 1;

/** Parse a `--name=value` numeric flag. Returns null if absent, NaN if malformed. */
function parseNumFlag(name: string): number | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return null;
  return Number(hit.slice(prefix.length));
}

async function main() {
  const commit = process.argv.includes('--commit');
  const all = process.argv.includes('--all');
  const limit = parseNumFlag('limit');
  const minPopularity = parseNumFlag('min-popularity');

  // ── Validate flag values ──
  if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) {
    console.error('[backfill-voteCount] --limit must be a positive integer.');
    process.exitCode = 1;
    return;
  }
  if (minPopularity !== null && (!Number.isFinite(minPopularity) || minPopularity < 0)) {
    console.error('[backfill-voteCount] --min-popularity must be a non-negative number.');
    process.exitCode = 1;
    return;
  }

  const hasScope = all || limit !== null || minPopularity !== null;

  // ── Fail-closed: --commit without an explicit scope is refused ──
  if (commit && !hasScope) {
    console.error(
      '[backfill-voteCount] Refusing to run full backfill without ' +
        '--all, --limit=N, or --min-popularity=N',
    );
    process.exitCode = 1;
    return;
  }

  // ── Selection: min-popularity filter first, then limit ──
  const totalInDb = await prisma.person.count();

  const people = await prisma.person.findMany({
    where: minPopularity !== null ? { popularity: { gte: minPopularity } } : {},
    select: { id: true, tmdbPersonId: true, popularity: true },
    // popularity desc (nulls last) keeps --limit deterministic and
    // browse-relevant; id asc is a stable tiebreaker.
    orderBy: [{ popularity: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    ...(limit !== null ? { take: limit } : {}),
  });
  const selected = people.length;

  // ── Describe active filters ──
  const filterParts: string[] = [];
  if (minPopularity !== null) filterParts.push(`min-popularity >= ${minPopularity}`);
  if (limit !== null) filterParts.push(`limit ${limit}`);
  if (all && filterParts.length === 0) filterParts.push('--all (no filters)');
  const filterDesc = filterParts.length ? filterParts.join(', ') : 'none';

  // ── Dry run ──
  if (!commit) {
    const estMin = Math.ceil((selected * EST_SECONDS_PER_PERSON) / 60);
    console.log('[backfill-voteCount] DRY RUN — no TMDb calls, no writes.');
    console.log(`  Total people in DB:  ${totalInDb}`);
    console.log(`  Active filters:      ${filterDesc}`);
    console.log(`  Selected people:     ${selected}`);
    console.log(
      `  Est. TMDb requests:  ~${selected * TMDB_REQUESTS_PER_PERSON} ` +
        `(2 per person: details + combined_credits)`,
    );
    console.log(`  Est. runtime:        ~${estMin} min (sequential, rough)`);
    console.log('  Rows written:        0 (dry run)');
    console.log('');
    console.log(
      '  To execute: add --commit with a scope flag ' +
        '(--all / --limit=N / --min-popularity=N).',
    );
    return;
  }

  // ── Commit mode ──
  console.log(
    `[backfill-voteCount] COMMIT — filters: ${filterDesc} — ` +
      `re-syncing ${selected} of ${totalInDb} people sequentially…\n`,
  );
  const startedAt = Date.now();
  let success = 0;
  let failed = 0;

  for (let i = 0; i < selected; i++) {
    const { tmdbPersonId } = people[i];
    try {
      await refreshPersonCache(tmdbPersonId);
      success++;
      console.log(`  [${i + 1}/${selected}] refreshed person ${tmdbPersonId}`);
    } catch (err) {
      // Continue on single-person failure — one bad person (TMDb 404,
      // transient 5xx) must not abort the whole backfill.
      failed++;
      console.error(
        `  [${i + 1}/${selected}] FAILED person ${tmdbPersonId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  const durationMin = ((Date.now() - startedAt) / 60000).toFixed(1);
  console.log('');
  console.log('[backfill-voteCount] done.');
  console.log(`  selected: ${selected}`);
  console.log(`  success:  ${success}`);
  console.log(`  failed:   ${failed}`);
  console.log(`  duration: ${durationMin} min`);
}

main()
  .catch((err: unknown) => {
    // Global failure only (e.g. the initial query threw). Per-person
    // failures are handled inside the loop and do not reach here.
    console.error('[backfill-voteCount] fatal:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
