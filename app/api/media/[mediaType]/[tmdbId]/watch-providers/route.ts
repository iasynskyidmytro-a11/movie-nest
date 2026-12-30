import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { logError } from '@/lib/log-error';
import { prisma } from '@/lib/prisma';
import {
  getWatchProvidersForMediaItem,
  isTitleHidden,
  type MediaTypeKey,
} from '@/lib/media-item-service';
import { noStore } from '@/lib/no-store';
import { tmdbActionLimit, tmdbReadLimit, TmdbRequestRefusedError } from '@/lib/tmdb-request-limit';

// ─── GET /api/media/[mediaType]/[tmdbId]/watch-providers ──────────────────────
// Watch provider chips (Stream / Rent / Buy) for the caller's region. DB-first
// via getWatchProvidersForMediaItem, which keeps the full multi-region TMDb
// response under a 7-day TTL.
//
// Response: { region, providers: { link, flatrate?, rent?, buy? } | null }.
// `providers` is null when the region has no entries for this title (e.g.
// unreleased there); the UI then hides the row entirely. 404 for an adult title,
// with a row or without one (`isTitleHidden`).
//
// Region: User.region (ISO-3166-1 alpha-2, default 'UA'), one indexed lookup
// per request.
//
// `no-store`: the answer is cut to the account's region, a personal setting,
// so a browser-cached copy would show the old region after a change. The DB
// cache above holds every region and absorbs repeat opens.

const ALLOWED_TYPES = new Set<MediaTypeKey>(['movie', 'tv']);

// `ads` bucket is editorial noise (free-with-ads YouTube channels etc.) so
// we keep only the actionable buckets + the per-region TMDb watch-page link.
const KEPT_KEYS = new Set(['link', 'flatrate', 'rent', 'buy']);

function sliceForRegion(
  full: { results?: Record<string, unknown> } | null | undefined,
  region: string,
): Record<string, unknown> | null {
  const block = full?.results?.[region] as Record<string, unknown> | undefined;
  if (!block || typeof block !== 'object') return null;
  const sliced: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(block)) {
    if (KEPT_KEYS.has(key)) sliced[key] = value;
  }
  // The watch-page link is required: without it the UI has nothing
  // actionable. The provider buckets are optional; TMDb's watch page is
  // authoritative for live availability anyway.
  return typeof sliced.link === 'string' ? sliced : null;
}

type Params = { params: Promise<{ mediaType: string; tmdbId: string }> };

export const GET = noStore(async function GET(_request: Request, { params }: Params) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { mediaType, tmdbId: tmdbIdRaw } = await params;
  if (!ALLOWED_TYPES.has(mediaType as MediaTypeKey)) {
    return NextResponse.json({ error: 'Invalid mediaType' }, { status: 400 });
  }
  const tmdbId = Number.parseInt(tmdbIdRaw, 10);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    return NextResponse.json({ error: 'Invalid tmdbId' }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where:  { id: userId },
    select: { region: true },
  });
  // User row should always exist for an authenticated session — falling back
  // to 'UA' just hardens against the unlikely auth/DB drift case.
  const region = user?.region ?? 'UA';

  try {
    if (await isTitleHidden(tmdbId, mediaType as MediaTypeKey, tmdbActionLimit(userId))) {
      return NextResponse.json({ error: 'Title is not available' }, { status: 404 });
    }
    const full = await getWatchProvidersForMediaItem(tmdbId, mediaType as MediaTypeKey, tmdbReadLimit(userId));
    const providers = sliceForRegion(full, region);
    return NextResponse.json({ region, providers });
  } catch (err) {
    if (err instanceof TmdbRequestRefusedError) return err.response;
    logError('[watch-providers] failed', err);
    return NextResponse.json({ error: 'Failed to fetch watch providers' }, { status: 502 });
  }
});
