// Fills MediaItem.postersJson + postersSyncedAt for every row still missing
// them. Only NULL rows are touched, so a re-run resumes and retries earlier
// failures. About 1.5-2h for ~16K rows at 4 concurrent TMDb calls; best run
// with the dev server stopped, since both share the TMDb quota.
//
// Usage:
//   npm run backfill:posters                  # process all NULL rows
//   npm run backfill:posters -- --limit 50    # smoke test first
//   npm run backfill:posters -- --dry-run     # count only, no TMDb calls
//   npm run backfill:posters -- --type movie  # restrict to movies
//   npm run backfill:posters -- --type tv     # restrict to TV
//
// A failure never aborts the run: it is listed in the summary and the row
// stays NULL for the next run.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });
import { prisma } from '@/lib/prisma';
import {
  getPostersForMediaItem,
  type MediaTypeKey,
} from '@/lib/media-item-service';
import { runTmdbInBackground } from '@/lib/tmdb';

const BATCH_SIZE = 50;

type Args = {
  limit?: number;
  dryRun: boolean;
  type?: MediaTypeKey;
};

function parseArgs(argv: string[]): Args {
  const out: Args = { dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--limit') {
      const v = Number.parseInt(argv[++i], 10);
      if (!Number.isFinite(v) || v <= 0) {
        throw new Error(`--limit requires a positive integer, got "${argv[i]}"`);
      }
      out.limit = v;
    } else if (a === '--type') {
      const v = argv[++i];
      if (v !== 'movie' && v !== 'tv') {
        throw new Error(`--type must be "movie" or "tv", got "${v}"`);
      }
      out.type = v;
    } else {
      throw new Error(`Unknown arg "${a}"`);
    }
  }
  return out;
}

function fmt(n: number): string {
  return n.toLocaleString();
}

function fmtDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h${m}m`;
  if (m > 0) return `${m}m${s}s`;
  return `${s}s`;
}

async function main() {
  const args = parseArgs(process.argv);

  const where = {
    postersSyncedAt: null,
    ...(args.type ? { mediaType: args.type } : {}),
  };

  const total = await prisma.mediaItem.count({ where });
  console.log(`MediaItems with no cached posters${args.type ? ` (${args.type})` : ''}: ${fmt(total)}`);

  if (args.dryRun) {
    console.log('--dry-run — exiting before any TMDb calls.');
    return;
  }

  const limit = Math.min(args.limit ?? total, total);
  if (limit === 0) {
    console.log('Nothing to do.');
    return;
  }

  console.log(`Processing up to ${fmt(limit)} rows in batches of ${BATCH_SIZE}…`);
  console.log('─'.repeat(60));

  // Load just the keys we need; ~50 bytes/row × 16K = ~800KB, fine to keep
  // in memory. Avoids cursor pagination complexity.
  const candidates = await prisma.mediaItem.findMany({
    where,
    select: { tmdbId: true, mediaType: true, title: true },
    take: limit,
    orderBy: { id: 'asc' },
  });

  const start = Date.now();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  const failures: { tmdbId: number; mediaType: string; title: string; err: string }[] = [];

  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    const batch = candidates.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (r) => {
        try {
          await getPostersForMediaItem(r.tmdbId, r.mediaType as MediaTypeKey);
          succeeded++;
        } catch (err) {
          failed++;
          failures.push({
            tmdbId:    r.tmdbId,
            mediaType: r.mediaType,
            title:     r.title,
            err:       err instanceof Error ? err.message : String(err),
          });
        } finally {
          processed++;
        }
      }),
    );

    const elapsed = Date.now() - start;
    const rate = processed / (elapsed / 1000);
    const etaSec = rate > 0 ? (limit - processed) / rate : 0;
    console.log(
      `  ${fmt(processed).padStart(6)}/${fmt(limit)}  ` +
      `(${fmt(succeeded)} ok, ${failed} fail)  ` +
      `${rate.toFixed(1)}/s  ETA ${fmtDuration(etaSec * 1000)}`,
    );
  }

  console.log('─'.repeat(60));
  console.log(`Wall time:  ${fmtDuration(Date.now() - start)}`);
  console.log(`Succeeded:  ${fmt(succeeded)}`);
  console.log(`Failed:     ${fmt(failed)}`);

  if (failures.length > 0) {
    console.log('');
    console.log('First 20 failures:');
    failures.slice(0, 20).forEach((f) => {
      console.log(`  ${f.mediaType}/${f.tmdbId}  "${f.title}"`);
      console.log(`    ${f.err}`);
    });
    if (failures.length > 20) {
      console.log(`  …and ${failures.length - 20} more`);
    }
    console.log('');
    console.log('Failed rows kept their NULL postersSyncedAt — re-run to retry.');
  }
}

runTmdbInBackground(main)
  .catch((err: unknown) => {
    console.error('FATAL:', err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
