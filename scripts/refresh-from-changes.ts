// Daily incremental refresh via TMDb /changes: polls /movie/changes and
// /tv/changes for the window, intersects the ids with the local catalog on
// (tmdbId, mediaType) and runs refreshMediaItem for each match (a TMDb 404
// soft-deletes the row, a 200 undeletes it). The full sweep is
// refresh-stale-rows.ts; see docs/project-context/DATABASE.md, "Cache TTL policy".
//
// Fail-closed: without `--commit` it only previews (fetch + intersect + log),
// so a lost flag never causes writes. On Windows `npm run X -- --flag` drops
// bare boolean flags (`--key=value` survives): a real run must call tsx directly.
//
// Usage (window defaults to yesterday → today):
//   npm run refresh:from-changes -- --start-date=2026-05-01 --end-date=2026-05-15
//   node_modules\.bin\tsx scripts\refresh-from-changes.ts --commit
//   node_modules\.bin\tsx scripts\refresh-from-changes.ts --type=movie --commit
//   --verbose lists every matched title, in preview and commit mode.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

import { prisma } from '@/lib/prisma';
import { fetchMovieChanges, fetchTvChanges } from '@/lib/tmdb';
import {
  refreshMediaItem,
  type MediaTypeKey,
} from '@/lib/media-item-service';

// TMDb's /changes endpoints accept a ≤14-day window per request; longer
// windows are chunked (chunkDateRange).
const MAX_WINDOW_DAYS = 14;

// refreshMediaItem already goes through the 4-slot withTmdbConcurrencyCap
// (lib/tmdb.ts); batches only give progress checkpoints on long runs.
const REFRESH_BATCH_SIZE = 50;

// PostgreSQL caps bind variables at 65535 and Prisma asserts at 32768; a wide
// /changes window can return 30K+ ids, so `tmdbId IN (...)` is chunked.
const SQL_IN_CHUNK_SIZE = 5000;

type Args = {
  startDate: Date;
  endDate:   Date;
  type?:     MediaTypeKey;
  commit:    boolean;  // Default false (preview only). Must be set explicitly for real writes.
  verbose:   boolean;
};

export function parseIsoDate(s: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new Error(`Invalid date "${s}", expected YYYY-MM-DD`);
  }
  const d = new Date(`${s}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date "${s}" — could not parse`);
  }
  return d;
}

export function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function parseArgs(argv: string[]): Args {
  let startDate: Date | null = null;
  let endDate:   Date | null = null;
  let type:      MediaTypeKey | undefined;
  let commit  = false;
  let verbose = false;

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--start-date=')) {
      startDate = parseIsoDate(a.slice('--start-date='.length));
    } else if (a.startsWith('--end-date=')) {
      endDate = parseIsoDate(a.slice('--end-date='.length));
    } else if (a.startsWith('--type=')) {
      const t = a.slice('--type='.length);
      if (t !== 'movie' && t !== 'tv') {
        throw new Error(`--type must be "movie" or "tv", got "${t}"`);
      }
      type = t;
    } else if (a === '--commit') {
      commit = true;
    } else if (a === '--verbose') {
      verbose = true;
    } else {
      throw new Error(`Unknown arg "${a}"`);
    }
  }

  // Defaults: yesterday → today (UTC)
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);

  startDate = startDate ?? yesterday;
  endDate   = endDate   ?? today;

  if (endDate.getTime() < startDate.getTime()) {
    throw new Error(
      `--end-date (${formatDate(endDate)}) must be >= --start-date (${formatDate(startDate)})`,
    );
  }

  return { startDate, endDate, type, commit, verbose };
}

// Split [start, end] into ≤MAX_WINDOW_DAYS-day windows with inclusive ends; the
// next window starts the day after, so no boundary day is fetched twice.
export function chunkDateRange(start: Date, end: Date): Array<{ start: Date; end: Date }> {
  const chunks: Array<{ start: Date; end: Date }> = [];
  const cursor = new Date(start);
  while (cursor.getTime() <= end.getTime()) {
    const chunkEnd = new Date(cursor);
    chunkEnd.setUTCDate(chunkEnd.getUTCDate() + MAX_WINDOW_DAYS - 1);
    if (chunkEnd.getTime() > end.getTime()) chunkEnd.setTime(end.getTime());
    chunks.push({ start: new Date(cursor), end: new Date(chunkEnd) });
    // Next chunk starts the day AFTER this chunk ended (no day overlap).
    cursor.setTime(chunkEnd.getTime());
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return chunks;
}

// TMDb caps `page` at 500 on every paginated endpoint; `page=501` is an HTTP
// 400, not an empty page. At 100 ids/page that is 50 000 changed ids per
// (mediaType, window), which a busy 14-day /movie/changes window can exceed.
const TMDB_MAX_PAGE = 500;

// Single-day windows that still overflow the page cap: /changes has no sub-day
// resolution, so only the first 500 pages are walked and the rest is missed
// this run. Listed in the summary so the operator can recover with
// `refresh:stale-rows` (the full sweep).
const truncatedWindows: string[] = [];

// Walks all pages of /movie/changes or /tv/changes for one window and returns
// the unique tmdbIds (a title changed several times can repeat across pages).
// If `total_pages` exceeds TMDB_MAX_PAGE, the window is halved (day-granular,
// no overlap) and each half walked recursively, down to single days; a single
// day that still overflows is walked capped and recorded in `truncatedWindows`.
export async function fetchAllChangedIds(
  mediaType: MediaTypeKey,
  startStr: string,
  endStr: string,
): Promise<Set<number>> {
  const fetchFn = mediaType === 'movie' ? fetchMovieChanges : fetchTvChanges;
  const ids = new Set<number>();

  const first = await fetchFn({ start_date: startStr, end_date: endStr, page: 1 });
  const totalPages = first.total_pages ?? 1;

  if (totalPages > TMDB_MAX_PAGE) {
    const start = parseIsoDate(startStr);
    const end   = parseIsoDate(endStr);
    const spanDays = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    if (spanDays >= 1) {
      // Left half ends at start + floor(span/2); right half starts the day
      // after — same no-day-overlap convention as chunkDateRange.
      const mid = new Date(start);
      mid.setUTCDate(mid.getUTCDate() + Math.floor(spanDays / 2));
      const rightStart = new Date(mid);
      rightStart.setUTCDate(rightStart.getUTCDate() + 1);
      console.log(
        `  ${mediaType}/changes ${startStr} → ${endStr}: ${totalPages} pages > ${TMDB_MAX_PAGE}, ` +
        `splitting into ${startStr} → ${formatDate(mid)} and ${formatDate(rightStart)} → ${endStr}`,
      );
      const left  = await fetchAllChangedIds(mediaType, startStr, formatDate(mid));
      const right = await fetchAllChangedIds(mediaType, formatDate(rightStart), endStr);
      for (const id of left)  ids.add(id);
      for (const id of right) ids.add(id);
      return ids;
    }
    // Single day and still over the cap — cannot narrow further.
    const label = `${mediaType}/changes ${startStr}`;
    truncatedWindows.push(label);
    console.warn(
      `  WARNING: ${label} has ${totalPages} pages but TMDb serves at most ${TMDB_MAX_PAGE}; ` +
      `walking the first ${TMDB_MAX_PAGE} only — the rest is NOT refreshed this run ` +
      `(recovery: refresh:stale-rows sweep).`,
    );
  }

  for (const item of first.results) ids.add(item.id);
  const lastPage = Math.min(totalPages, TMDB_MAX_PAGE);
  for (let page = 2; page <= lastPage; page++) {
    const res = await fetchFn({ start_date: startStr, end_date: endStr, page });
    for (const item of res.results) ids.add(item.id);
  }
  return ids;
}

type Match = { tmdbId: number; mediaType: MediaTypeKey; title: string };

// Per-mediaType `tmdbId IN [...]` query, chunked by SQL_IN_CHUNK_SIZE (bind
// variable caps). The ids are unique per mediaType, so chunks cannot repeat rows.
export async function findExistingByTmdbIds(
  mediaType: MediaTypeKey,
  ids: number[],
): Promise<Match[]> {
  const out: Match[] = [];
  for (let i = 0; i < ids.length; i += SQL_IN_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + SQL_IN_CHUNK_SIZE);
    const rows = await prisma.mediaItem.findMany({
      where:  {
        mediaType,
        tmdbId:        { in: chunk },
        tmdbDeletedAt: null,
      },
      select: { tmdbId: true, mediaType: true, title: true },
    });
    for (const r of rows) {
      out.push({ tmdbId: r.tmdbId, mediaType, title: r.title });
    }
  }
  return out;
}

// Tuple-safe intersection: one query per mediaType with a fixed `mediaType`.
// Never `tmdbId IN [...] AND mediaType IN [...]`, which would match movie 550
// against tv 550: the identity key is (tmdbId, mediaType).
export async function intersectWithCatalog(
  movieIds: Set<number>,
  tvIds:    Set<number>,
  typeFilter: MediaTypeKey | undefined,
): Promise<Match[]> {
  const matches: Match[] = [];

  if ((!typeFilter || typeFilter === 'movie') && movieIds.size > 0) {
    matches.push(...(await findExistingByTmdbIds('movie', Array.from(movieIds))));
  }

  if ((!typeFilter || typeFilter === 'tv') && tvIds.size > 0) {
    matches.push(...(await findExistingByTmdbIds('tv', Array.from(tvIds))));
  }

  return matches;
}

async function main() {
  const t0 = Date.now();
  const args = parseArgs(process.argv);

  console.log(`[refresh-from-changes] window: ${formatDate(args.startDate)} → ${formatDate(args.endDate)}`);
  if (args.type)   console.log(`  type filter: ${args.type}`);
  if (!args.commit) console.log(`  PREVIEW MODE — no DB writes (real run requires --commit via direct tsx, see script header)`);

  const chunks = chunkDateRange(args.startDate, args.endDate);
  if (chunks.length > 1) {
    console.log(`  chunking into ${chunks.length} windows of ≤${MAX_WINDOW_DAYS}d`);
  }

  // Fetch all changes from TMDb, deduplicating across pages and chunks.
  const movieIds = new Set<number>();
  const tvIds    = new Set<number>();
  for (const chunk of chunks) {
    const startStr = formatDate(chunk.start);
    const endStr   = formatDate(chunk.end);

    if (!args.type || args.type === 'movie') {
      const ids = await fetchAllChangedIds('movie', startStr, endStr);
      for (const id of ids) movieIds.add(id);
    }
    if (!args.type || args.type === 'tv') {
      const ids = await fetchAllChangedIds('tv', startStr, endStr);
      for (const id of ids) tvIds.add(id);
    }
  }

  console.log(`  TMDb /changes returned: ${movieIds.size} movies, ${tvIds.size} tv (deduped)`);

  // Tuple-safe intersection with our catalog.
  const matches = await intersectWithCatalog(movieIds, tvIds, args.type);
  console.log(`  matched in our catalog: ${matches.length}`);

  // Preview path (default): log + exit. No mutations, no refreshMediaItem calls.
  // Real writes require explicit --commit — fail-closed design (see header).
  if (!args.commit) {
    if (args.verbose) {
      for (const m of matches) {
        console.log(`  [preview] would refresh: ${m.mediaType}/${m.tmdbId} "${m.title}"`);
      }
    }
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[refresh-from-changes] PREVIEW complete in ${elapsed}s — no mutations (use direct tsx with --commit to write)`);
    return;
  }

  if (matches.length === 0) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[refresh-from-changes] nothing to do — completed in ${elapsed}s`);
    return;
  }

  // Refresh in batches. refreshMediaItem already throttles through
  // withTmdbConcurrencyCap (lib/tmdb.ts); a separate queue would double-throttle.
  let updated = 0, deleted = 0, failed = 0;

  for (let i = 0; i < matches.length; i += REFRESH_BATCH_SIZE) {
    const batch = matches.slice(i, i + REFRESH_BATCH_SIZE);
    await Promise.all(batch.map(async (m) => {
      try {
        const result = await refreshMediaItem(m.tmdbId, m.mediaType);
        if (result === 'updated')      updated++;
        else if (result === 'deleted') deleted++;
        else                           failed++;  // 'not_found' shouldn't happen — we just SELECTed it
        if (args.verbose) {
          console.log(`  ${result}: ${m.mediaType}/${m.tmdbId} "${m.title}"`);
        }
      } catch (err) {
        failed++;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`  failed: ${m.mediaType}/${m.tmdbId} "${m.title}" — ${msg}`);
      }
    }));

    if (matches.length > REFRESH_BATCH_SIZE) {
      const done = Math.min(i + REFRESH_BATCH_SIZE, matches.length);
      console.log(`  progress: ${done}/${matches.length}`);
    }
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[refresh-from-changes] completed in ${elapsed}s`);
  console.log(`  refreshed:    ${updated}`);
  console.log(`  soft-deleted: ${deleted}`);
  console.log(`  failed:       ${failed}`);
  if (truncatedWindows.length > 0) {
    console.warn(`  TRUNCATED:    ${truncatedWindows.length} window(s) hit TMDb's ${TMDB_MAX_PAGE}-page cap at 1-day granularity: ${truncatedWindows.join(', ')}`);
  }
}

// Auto-run only when executed directly (not when imported by tests).
// Vitest sets process.env.VITEST=true automatically.
if (!process.env.VITEST) {
  main()
    .catch((err: unknown) => {
      console.error('[refresh-from-changes] FATAL:', err instanceof Error ? err.message : err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
