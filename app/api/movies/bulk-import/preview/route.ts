import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { FOLDER_IMPORT_OPEN } from '@/lib/folder-import';
import { limitRefusal } from '@/lib/rate-limit';
import { isSameOrigin } from '@/lib/request-security';
import {
  findMovieByTitleYear,
  findTmdbMovieMatch,
  type MatchConfidence,
  type MatchReason,
} from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { noStore } from '@/lib/no-store';
import { errorKind } from '@/lib/error-kind';
import { TmdbHttpError } from '@/lib/tmdb';

// ─── POST /api/movies/bulk-import/preview ─────────────────────────────────────
// Read-only dry run for the bulk-import folder flow. The dialog calls it on
// the review step to tag each row "Already in Nest" / "Already in Wishlist"
// before any write, and forwards the resolved tmdbIds to the real import so
// it can skip resolution. Movie-only: `mediaType` is always 'movie'.
//
// Per item (concurrency 5):
//   1. findMovieByTitleYear against the local catalog (±1 year); a hit skips TMDB.
//   2. On a miss, findTmdbMovieMatch - the same search as the import
//      route, so preview and import never resolve a row differently.
//   3. MediaItem read: no row means the user cannot have the title.
//   4. UserMedia read: present = already in Nest or Wishlist.
//
// Writes no MediaItem and no UserMedia; findTmdbMovieMatch stores its outcome in
// the search cache. A catalog hit costs two indexed reads.

export const runtime = 'nodejs';

const MAX_ITEMS = 500;
const CONCURRENCY = 5;

interface PreviewItemInput {
  title: string;
  year: number;
}

type AlreadyIn = 'nest' | 'wishlist' | null;
type ItemStatus = 'matched' | 'no-match' | 'failed' | 'ambiguous';

/** One candidate in an `'ambiguous'` preview result. The dialog renders
 * these as a dropdown so the user can pick which `tmdbId` to import. */
interface AmbiguousCandidate {
  tmdbId: number;
  title: string;
  year: number;
}

interface PreviewItemResult {
  index: number;
  status: ItemStatus;
  /** TMDB id of the matched title — present when status is 'matched'. */
  tmdbId?: number;
  /** TMDB's canonical title for the match. */
  matchedTitle?: string;
  /** Where this title sits in the user's library, or null if not in. */
  alreadyIn?: AlreadyIn;
  /**
   * 'high' = exact year, 'medium' = ±1 year, 'low' = title mismatch via the
   * TMDB fallback. Lets the dialog flag rows worth a second look.
   */
  matchConfidence?: MatchConfidence;
  /**
   * Year of the matched candidate, shown as "input -> matched" when it
   * differs from the parsed year. Informational: the import uses tmdbId only.
   */
  matchedYear?: number;
  /**
   * Why the match isn't exact; the values are described at `MatchReason`
   * (lib/media-item-service.ts). Informational; never used in matching logic.
   */
  matchReason?: MatchReason;
  /**
   * The choices when status='ambiguous'; the picked tmdbId is sent to the
   * import endpoint as `item.tmdbId`.
   */
  candidates?: AmbiguousCandidate[];
  /** Human-readable error reason; only on 'failed'. */
  error?: string;
}

interface PreviewSummary {
  matched: number;
  alreadyInNest: number;
  alreadyInWishlist: number;
  noMatch: number;
  ambiguous: number;
  failed: number;
}

export const POST = noStore(async function POST(request: Request) {
  // Before the session check: that check records the activity of the session,
  // and a closed route writes nothing.
  if (!FOLDER_IMPORT_OPEN) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  // A rate-limit key of its own, so a preview cannot lock the user out of
  // the import that follows; more lenient, since a preview is read-only.
  // 429 when the limit refuses; 503 when it could not be checked.
  const refusal = await limitRefusal({ scope: 'bulk-import-preview', id: userId }, 3, 60_000);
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

      const summary: PreviewSummary = {
        matched: 0,
        alreadyInNest: 0,
        alreadyInWishlist: 0,
        noMatch: 0,
        ambiguous: 0,
        failed: 0,
      };

      for (let i = 0; i < items.length; i += CONCURRENCY) {
        if (cancelled) break;
        const chunk = items.slice(i, i + CONCURRENCY);
        await Promise.all(
          chunk.map(async (item, j) => {
            const index = i + j;
            try {
              const result = await previewOne(userId, item, index);
              tally(summary, result);
              send(null, result);
            } catch (err) {
              // The text of an error stays inside: it can name the
              // database's address or a query.
              const kind = err instanceof TmdbHttpError ? `${errorKind(err)} ${err.status}` : errorKind(err);
              console.error('[bulk-import-preview] title not checked:', kind);
              summary.failed++;
              send(null, {
                index,
                status: 'failed',
                error: 'Could not check this title.',
              } satisfies PreviewItemResult);
            }
          }),
        );
      }

      send('done', summary);
      try {
        controller.close();
      } catch {
        // Already closed.
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      // The same value `noStore` puts on every answer of this handler,
      // the early JSON ones included.
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}, { noTransform: true });

async function previewOne(
  userId: string,
  item: PreviewItemInput,
  index: number,
): Promise<PreviewItemResult> {
  // [1] DB-first lookup (the helper fixes mediaType='movie'): 'matched' is
  // final, 'ambiguous' (2+ tied candidates) goes to the user to pick, null
  // falls through to TMDB.
  const cached = await findMovieByTitleYear(item.title, item.year);
  if (cached?.status === 'matched') {
    return finalizeMatch(
      userId,
      index,
      cached.id,
      cached.tmdbId,
      cached.title,
      cached.matchConfidence,
      cached.matchedYear,
      item.year,
      cached.matchReason,
    );
  }
  if (cached?.status === 'ambiguous') {
    return {
      index,
      status: 'ambiguous',
      matchConfidence: 'low',
      matchReason: 'ambiguous',
      candidates: cached.candidates.map((c) => ({
        tmdbId: c.tmdbId,
        title: c.title,
        year: c.year,
      })),
    };
  }

  // [2] TMDB fallback: the same helper as the import route.
  const tmdb = await findTmdbMovieMatch(item.title, item.year);
  if (!tmdb) {
    return { index, status: 'no-match' };
  }

  if (tmdb.status === 'ambiguous') {
    return {
      index,
      status: 'ambiguous',
      matchConfidence: 'low',
      matchReason: 'ambiguous',
      candidates: tmdb.candidates.map((c) => ({
        tmdbId: c.id,
        title: c.title,
        year: c.year,
      })),
    };
  }

  // [3] Catalog read. Pure findUnique — preview is read-only by contract.
  // Hardcoded `mediaType: 'movie'` so the (tmdbId, mediaType) composite
  // unique key always lands in the movie partition.
  const mediaItem = await prisma.mediaItem.findUnique({
    where: {
      tmdbId_mediaType: {
        tmdbId: tmdb.id,
        mediaType: 'movie',
      },
    },
    select: { id: true },
  });

  if (!mediaItem) {
    return {
      index,
      status: 'matched',
      tmdbId: tmdb.id,
      matchedTitle: tmdb.title,
      matchConfidence: tmdb.matchConfidence,
      matchedYear: tmdb.matchedYear,
      matchReason: resolveMatchReason(
        tmdb.matchConfidence,
        tmdb.matchedYear,
        item.year,
        tmdb.matchReason,
      ),
      alreadyIn: null,
    };
  }

  return finalizeMatch(
    userId,
    index,
    mediaItem.id,
    tmdb.id,
    tmdb.title,
    tmdb.matchConfidence,
    tmdb.matchedYear,
    item.year,
    tmdb.matchReason,
  );
}

/**
 * Looks up UserMedia for a resolved MediaItem. Shared by the DB-first and
 * TMDB-fallback paths, so both produce the same event shape.
 */
async function finalizeMatch(
  userId: string,
  index: number,
  mediaItemId: string,
  tmdbId: number,
  matchedTitle: string,
  matchConfidence: MatchConfidence,
  matchedYear: number,
  inputYear: number,
  helperMatchReason?: MatchReason,
): Promise<PreviewItemResult> {
  const userMedia = await prisma.userMedia.findUnique({
    where: {
      userId_mediaItemId: { userId, mediaItemId },
    },
    select: { inWishList: true },
  });

  const alreadyIn: AlreadyIn = userMedia
    ? userMedia.inWishList
      ? 'wishlist'
      : 'nest'
    : null;

  return {
    index,
    status: 'matched',
    tmdbId,
    matchedTitle,
    matchConfidence,
    matchedYear,
    matchReason: resolveMatchReason(
      matchConfidence,
      matchedYear,
      inputYear,
      helperMatchReason,
    ),
    alreadyIn,
  };
}

/**
 * Why a match is not exact. The helper's own reason ('title mismatch' from
 * the loose TMDB pass, which the route cannot compute) wins; otherwise
 * 'year mismatch' for a 'medium' match whose year differs from the input.
 * Undefined for exact matches.
 */
function resolveMatchReason(
  matchConfidence: MatchConfidence,
  matchedYear: number,
  inputYear: number,
  helperMatchReason?: MatchReason,
): MatchReason | undefined {
  if (helperMatchReason) return helperMatchReason;
  if (matchConfidence === 'medium' && matchedYear !== inputYear) {
    return 'year mismatch';
  }
  return undefined;
}

type ValidationResult =
  | { ok: true; items: PreviewItemInput[] }
  | { ok: false; error: string };

function validateItems(raw: unknown): ValidationResult {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Body.items must be an array' };
  }
  if (raw.length === 0) {
    return { ok: false, error: 'No items to preview' };
  }
  if (raw.length > MAX_ITEMS) {
    return {
      ok: false,
      error: `Too many items: max ${MAX_ITEMS}, got ${raw.length}`,
    };
  }

  const items: PreviewItemInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const it = raw[i] as Partial<PreviewItemInput> | null | undefined;
    // Movie-only: a stray `mediaType` field on the wire is ignored, so older
    // clients do not break.
    if (
      !it ||
      typeof it.title !== 'string' ||
      it.title.trim().length === 0 ||
      it.year == null ||
      typeof it.year !== 'number' ||
      !Number.isInteger(it.year) ||
      it.year < 1888 ||
      it.year > 2100
    ) {
      return { ok: false, error: `Invalid item at index ${i}` };
    }
    items.push({
      title: it.title.trim(),
      year: it.year,
    });
  }
  return { ok: true, items };
}

function tally(summary: PreviewSummary, r: PreviewItemResult): void {
  if (r.status === 'no-match') {
    summary.noMatch++;
  } else if (r.status === 'ambiguous') {
    summary.ambiguous++;
  } else if (r.status === 'failed') {
    summary.failed++;
  } else {
    summary.matched++;
    if (r.alreadyIn === 'nest') summary.alreadyInNest++;
    else if (r.alreadyIn === 'wishlist') summary.alreadyInWishlist++;
  }
}
