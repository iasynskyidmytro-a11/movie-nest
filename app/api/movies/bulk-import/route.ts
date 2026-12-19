import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { Prisma } from '@prisma/client';
import { authOptions } from '@/lib/auth';
import { limitRefusal } from '@/lib/rate-limit';
import { isSameOrigin } from '@/lib/request-security';
import {
  findMovieByTitleYear,
  findTmdbMovieMatch,
  getOrCreateMediaItem,
} from '@/lib/media-item-service';
import { TmdbHttpError } from '@/lib/tmdb';
import { prisma } from '@/lib/prisma';
import { noStore } from '@/lib/no-store';

// ─── POST /api/movies/bulk-import ─────────────────────────────────────────────
// Backs "Import from folder" on /transfer. Takes `{ title, year?, destination,
// tmdbId? }` items parsed on the client (lib/bulk-import-parser.ts) and
// streams per-item results as Server-Sent Events. Movie-only: `mediaType` is
// always 'movie'; a stray value on the wire is ignored.
//
// Per item (concurrency 5):
//   1. Resolve tmdbId: the preview's `item.tmdbId` as-is; else
//      findMovieByTitleYear against the local catalog (±1 year); else
//      findTmdbMovieMatch, the same helper as the preview route, so preview
//      and import never resolve a row differently.
//   2. getOrCreateMediaItem(tmdbId, 'movie'): TMDB details only on a cache miss.
//   3. Existing UserMedia -> 'already-in-library'.
//   4. Otherwise create the row -> 'added'.
//
// A title already in the library is never moved between Nest and Wishlist,
// whatever the requested destination: the user's placement wins
// (docs/project-context/FEATURES.md).

export const runtime = 'nodejs';

// Worst case (every item a TMDB cache miss): 500 × ~200 ms / 5 = ~20 s, well
// within typical hosting timeouts. The cap counts items after the client's
// dedup, so it matches the number the user sees in the preview.
const MAX_ITEMS = 500;

const CONCURRENCY = 5;

interface BulkImportItemInput {
  title: string;
  year: number | null;
  destination: 'nest' | 'wishlist';
  /**
   * TMDB id resolved by the preview. When present, the DB-first + TMDB
   * resolution is skipped, so a title is not looked up twice.
   */
  tmdbId?: number;
  /**
   * Title the preview resolved (or of the candidate picked on an ambiguous
   * row), for the progress log without a TMDB fetch. Informational: identity
   * is `tmdbId + mediaType='movie'`. Fallback: `item.matchedTitle` -> cached
   * `MediaItem.title` -> `item.title`.
   */
  matchedTitle?: string;
  /**
   * Release year of the matched candidate. Same priority chain as
   * `matchedTitle`: `item.matchedYear` → cached `MediaItem.year` /
   * `releaseDate` → `item.year`. Informational only.
   */
  matchedYear?: number;
}

type ItemStatus = 'added' | 'already-in-library' | 'no-match' | 'failed';

interface BulkImportItemResult {
  index: number;
  status: ItemStatus;
  /** TMDB id of the matched title — present for added / already-in-library. */
  tmdbId?: number;
  /** TMDB's canonical title, surfaced so the UI can show what we matched. */
  matchedTitle?: string;
  /** Release year of the matched candidate; mirrors preview's
   *  `matchedYear`. Informational; identity is `tmdbId + mediaType`. */
  matchedYear?: number;
  /** Human-readable error reason; only on `status: 'failed'`. */
  error?: string;
}

interface BulkImportSummary {
  added: number;
  alreadyInLibrary: number;
  noMatch: number;
  failed: number;
}

export const POST = noStore(async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  // 429 when the limit refuses; 503 when it could not be checked.
  const refusal = await limitRefusal({ scope: 'bulk-import', id: session.user.id }, 1, 60_000);
  if (refusal) return refusal;

  let body: { items?: unknown } | null;
  try {
    body = (await request.json()) as { items?: unknown } | null;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const validation = validateItems(body?.items);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const items = validation.items;
  const userId = session.user.id;

  // SSE stream — each per-item completion enqueues one `data:` event; final
  // `event: done` carries the aggregate summary so the client can show a
  // closing toast and trigger router.refresh() once.
  let cancelled = false;

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (event: string | null, data: unknown): void => {
        if (cancelled) return;
        try {
          const eventLine = event ? `event: ${event}\n` : '';
          controller.enqueue(
            encoder.encode(`${eventLine}data: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          cancelled = true;
        }
      };

      const summary: BulkImportSummary = {
        added: 0,
        alreadyInLibrary: 0,
        noMatch: 0,
        failed: 0,
      };

      // Process in chunks of CONCURRENCY. Manual chunking instead of p-limit
      // to keep zero new deps; for 500 items × concurrency 5 = 100 chunks max,
      // performance is identical to a true work-queue scheduler.
      for (let i = 0; i < items.length; i += CONCURRENCY) {
        if (cancelled) break;
        const chunk = items.slice(i, i + CONCURRENCY);
        await Promise.all(
          chunk.map(async (item, j) => {
            const index = i + j;
            try {
              const result = await processOne(userId, item, index);
              tally(summary, result.status);
              send(null, result);
            } catch (err) {
              // The full error goes to the server log; the client gets a
              // short summary, since raw Prisma / TMDB messages carry SQL
              // fragments, stack traces and internal field names that
              // confuse the user and leak schema details.
              console.error('[bulk-import] processOne failed:', err);
              tally(summary, 'failed');
              send(null, {
                index,
                status: 'failed',
                error: friendlyErrorMessage(err),
              } satisfies BulkImportItemResult);
            }
          }),
        );
      }

      send('done', summary);
      try {
        controller.close();
      } catch {
        // Already closed via cancel() — nothing to do.
      }
    },
    cancel() {
      // Client disconnected. In-flight items still finish (they cannot be
      // cancelled), but their `send()` becomes a no-op. Rows already written
      // stay: the import is idempotent, so a retry adds no duplicates.
      cancelled = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      // The same value `noStore` puts on every answer of this handler,
      // the early JSON ones included.
      'Cache-Control': 'no-store, no-transform',
      // Disable nginx/proxy buffering so events flush immediately rather
      // than batching at the edge. Harmless when no nginx is in front.
      'X-Accel-Buffering': 'no',
    },
  });
}, { noTransform: true });

// ─── Per-item processing ─────────────────────────────────────────────────────

async function processOne(
  userId: string,
  item: BulkImportItemInput,
  index: number,
): Promise<BulkImportItemResult> {
  // [1] Resolve tmdbId. Track matched title/year through the same flow so
  // we can surface them in the SSE result without an extra TMDB fetch.
  // Priority: preview-supplied → server-resolved → catalog → input.
  let tmdbId: number;
  let matchedTitle: string | undefined = item.matchedTitle;
  let matchedYear: number | undefined = item.matchedYear;

  if (typeof item.tmdbId === 'number') {
    // [1a] Pre-resolved by preview (or by the user's pick on an ambiguous
    // row). Trust the id. Title/year, if forwarded, are taken as-is;
    // otherwise the catalog read below fills them in.
    tmdbId = item.tmdbId;
  } else if (item.year != null) {
    // [1b] DB-first lookup with ±1 year tolerance.
    const cached = await findMovieByTitleYear(item.title, item.year);
    if (cached?.status === 'matched') {
      tmdbId = cached.tmdbId;
      matchedTitle ??= cached.title;
      matchedYear ??= cached.matchedYear;
    } else if (cached?.status === 'ambiguous') {
      // Multiple equally-plausible candidates; without a user pick the
      // import would silently grab the wrong one. Bail with a friendly
      // error so the dialog flags the row instead of writing a guess.
      return {
        index,
        status: 'failed',
        error: 'Multiple possible matches - open preview to pick one.',
      };
    } else {
      // [1c] TMDB fallback. Shared helper with the preview route, with the
      // same ambiguity / title-mismatch detection.
      const tmdb = await findTmdbMovieMatch(item.title, item.year);
      if (!tmdb) {
        return { index, status: 'no-match' };
      }
      if (tmdb.status === 'ambiguous') {
        return {
          index,
          status: 'failed',
          error: 'Multiple possible matches - open preview to pick one.',
        };
      }
      tmdbId = tmdb.id;
      matchedTitle ??= tmdb.title;
      matchedYear ??= tmdb.matchedYear;
    }
  } else {
    // No tmdbId AND no year — validation should have rejected this, but
    // guard for safety.
    return { index, status: 'no-match' };
  }

  // [2] Catalog row, keyed (tmdbId, 'movie'); one TMDB details fetch only on
  // a cache miss.
  const mediaItem = await getOrCreateMediaItem(tmdbId, 'movie');

  // Undelete silently: we reach this point only when the TMDb search
  // returned a valid result for `tmdbId`, so a soft-delete flag from an
  // earlier /changes run is out of date. Clearing it keeps /nest from showing
  // the "no longer in TMDb" badge on a freshly imported row.
  if (mediaItem.tmdbDeletedAt) {
    await prisma.mediaItem.update({
      where: { id: mediaItem.id },
      data:  { tmdbDeletedAt: null },
    });
    mediaItem.tmdbDeletedAt = null;
  }

  // Fill matchedTitle / matchedYear from the catalog row if still missing (no
  // extra fetch); the input title/year is the last fallback, so the SSE event
  // is never blank.
  if (!matchedTitle) matchedTitle = mediaItem.title || item.title;
  if (matchedYear == null) {
    matchedYear = parseMediaItemYear(mediaItem) ?? item.year ?? undefined;
  }

  // [3] Already in this user's library? Conflict policy: report as such and
  // do NOT move between Nest/Wishlist regardless of requested destination.
  // Bulk import respects manual user arrangement.
  const existing = await prisma.userMedia.findUnique({
    where: {
      userId_mediaItemId: { userId, mediaItemId: mediaItem.id },
    },
  });
  if (existing) {
    return {
      index,
      status: 'already-in-library',
      tmdbId,
      matchedTitle,
      matchedYear,
    };
  }

  // [4] Insert. Race-safety: two concurrent items in the same chunk could
  // resolve to the same tmdbId (e.g., user ticked a duplicate). The first
  // create wins; the second hits the (userId, mediaItemId) unique constraint
  // and we re-classify it as already-in-library to keep the summary accurate.
  try {
    await prisma.userMedia.create({
      data: {
        userId,
        mediaItemId:     mediaItem.id,
        inWatchList:     true,
        inWishList:      item.destination === 'wishlist',
        bucketEnteredAt: new Date(),
      },
    });
    return { index, status: 'added', tmdbId, matchedTitle, matchedYear };
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      return {
        index,
        status: 'already-in-library',
        tmdbId,
        matchedTitle,
        matchedYear,
      };
    }
    throw err;
  }
}

/**
 * Release year from the `year` column or the first 4 chars of
 * `releaseDate`; null when neither is a 4-digit year.
 */
function parseMediaItemYear(m: {
  year?: string | null;
  releaseDate?: string | null;
}): number | null {
  if (m.year && /^\d{4}$/.test(m.year)) return parseInt(m.year, 10);
  if (m.releaseDate) {
    const s = m.releaseDate.slice(0, 4);
    if (/^\d{4}$/.test(s)) return parseInt(s, 10);
  }
  return null;
}

// ─── Validation ──────────────────────────────────────────────────────────────

type ValidationResult =
  | { ok: true; items: BulkImportItemInput[] }
  | { ok: false; error: string };

function validateItems(raw: unknown): ValidationResult {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Body.items must be an array' };
  }
  if (raw.length === 0) {
    return { ok: false, error: 'No items to import' };
  }
  if (raw.length > MAX_ITEMS) {
    return {
      ok: false,
      error: `Too many items: max ${MAX_ITEMS}, got ${raw.length}`,
    };
  }

  const items: BulkImportItemInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const it = raw[i] as Partial<BulkImportItemInput> | null | undefined;
    // A stray `mediaType` field is ignored. Year is required unless a
    // pre-resolved tmdbId is supplied: the DB-first and TMDB lookups need
    // it, the tmdbId path does not.
    if (
      !it ||
      typeof it.title !== 'string' ||
      it.title.trim().length === 0 ||
      (it.destination !== 'nest' && it.destination !== 'wishlist') ||
      (it.tmdbId == null &&
        (it.year == null ||
          typeof it.year !== 'number' ||
          !Number.isInteger(it.year) ||
          it.year < 1888 ||
          it.year > 2100)) ||
      (it.tmdbId != null &&
        (typeof it.tmdbId !== 'number' ||
          !Number.isInteger(it.tmdbId) ||
          it.tmdbId <= 0)) ||
      // matchedTitle / matchedYear are optional informational fields; if
      // present they must be the right shape (non-empty string / 4-digit
      // year). Server doesn't use them for identity, so wrong values
      // would just lead to a confusing log entry — reject them up-front.
      (it.matchedTitle != null &&
        (typeof it.matchedTitle !== 'string' ||
          it.matchedTitle.trim().length === 0)) ||
      (it.matchedYear != null &&
        (typeof it.matchedYear !== 'number' ||
          !Number.isInteger(it.matchedYear) ||
          it.matchedYear < 1888 ||
          it.matchedYear > 2100))
    ) {
      return { ok: false, error: `Invalid item at index ${i}` };
    }
    items.push({
      title: it.title.trim(),
      year: it.year ?? null,
      destination: it.destination,
      tmdbId: it.tmdbId ?? undefined,
      matchedTitle: it.matchedTitle ?? undefined,
      matchedYear: it.matchedYear ?? undefined,
    });
  }
  return { ok: true, items };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Short, user-readable summaries for the import log. Raw Prisma / TMDB /
 * network errors carry SQL field names, HTTP statuses and stack traces that
 * are not actionable in the dialog and may leak the schema to the client.
 */
function friendlyErrorMessage(err: unknown): string {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return 'Database error while saving the row. Try again or check the server logs.';
  }
  if (err instanceof TmdbHttpError) {
    return 'TMDB lookup failed. The remote service may be rate-limited or down.';
  }
  if (err instanceof Error) {
    if (/fetch failed|network|ENOTFOUND|ECONNREFUSED/i.test(err.message)) {
      return 'Network error reaching TMDB.';
    }
  }
  return 'Unexpected error during import.';
}

function tally(summary: BulkImportSummary, status: ItemStatus): void {
  if (status === 'added') summary.added++;
  else if (status === 'already-in-library') summary.alreadyInLibrary++;
  else if (status === 'no-match') summary.noMatch++;
  else summary.failed++;
}
