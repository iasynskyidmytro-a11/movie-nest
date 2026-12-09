import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth',  () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
// Spread the real module via importOriginal so non-mocked exports (notably
// parseCollectionJson, which formatUserMedia calls when building the response)
// pass through. A bare full-replacement mock omitted it, so response
// formatting threw → route 500 → status assertions failed. See the
// importOriginal note in AI_DEVELOPMENT_GUIDELINES (mock-drift hazard).
vi.mock('@/lib/media-item-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/media-item-service')>()),
  getOrCreateMediaItem:  vi.fn(),
  fetchPeopleForMedia:   vi.fn(async () => null),
  fetchPeopleForMediaBatch: vi.fn(async () => new Map()),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    userMedia: {
      findUnique: vi.fn(),
      findFirst:  vi.fn(),
      findMany:   vi.fn(),
      create:     vi.fn(),
      update:     vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

import { POST as POST_ADD }  from '@/app/api/movies/route';
import { PATCH }              from '@/app/api/movies/[id]/route';
import { POST as POST_BULK_MOVE } from '@/app/api/movies/move/bulk/route';
import { getServerSession }   from 'next-auth';
import { prisma }             from '@/lib/prisma';
import { getOrCreateMediaItem } from '@/lib/media-item-service';

// ── Constants & helpers ──────────────────────────────────────────────────────

const USER_ID = 'user_test_bucket';
const ORIGIN  = 'http://localhost:3000';

function setSession() {
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: USER_ID } } as never);
}

function makeMediaItem(tmdbId: number, mediaType: 'movie' | 'tv' = 'movie') {
  return {
    id:           `mi_${tmdbId}_${mediaType}`,
    tmdbId,
    mediaType,
    title:        'Test Title',
    // The full payload mapper reads many fields; nulls are fine here because
    // we only assert on what was passed to prisma writes, not on the
    // response body shape.
    imdbId:           null, originalTitle: null, overview: null,
    releaseDate:      null, posterPath:    null, backdropPath: null,
    tmdbRating:       null, tmdbVoteCount: null, runtime:    null,
    genre:            null, director:      null, writer:     null,
    actors:           null, country:       null, originalLanguage: null,
    year:             null, tmdbSyncedAt:  null, trailerSite: null,
    trailerKey:       null, trailerType:   null, trailerName: null,
    trailerOfficial:  null, trailerPublishedAt: null,
    tagline:          null, productionCompanies: null,
    budget:           null, revenue:       null,
    numberOfSeasons:  null, numberOfEpisodes: null, episodeRunTime: null,
    createdAt:        new Date('2026-04-01T00:00:00.000Z'),
    updatedAt:        new Date('2026-04-01T00:00:00.000Z'),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  setSession();
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/movies — set on insert
// ─────────────────────────────────────────────────────────────────────────────

describe('POST /api/movies — bucketEnteredAt on insert', () => {
  it('passes bucketEnteredAt: Date to prisma.userMedia.create', async () => {
    const mi = makeMediaItem(603);
    vi.mocked(getOrCreateMediaItem).mockResolvedValue(mi as never);
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValue({
      id:                'um_new', userId: USER_ID, mediaItemId: mi.id,
      inWatchList:       true, inWishList: false,
      filePath:          null, posterPathOverride: null,
      bucketEnteredAt:   new Date(),
      createdAt:         new Date(), updatedAt: new Date(),
      mediaItem:         mi,
    } as never);

    const before = Date.now();
    const res = await POST_ADD(new NextRequest(`${ORIGIN}/api/movies`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ id: 'tmdb-movie-603', inWishList: false }),
    }));
    const after = Date.now();

    expect(res.status).toBe(200);
    expect(prisma.userMedia.create).toHaveBeenCalledTimes(1);
    const data = vi.mocked(prisma.userMedia.create).mock.calls[0][0].data;
    // Genuine first-add defaults the watch marker on — this is the ONLY path
    // that should set inWatchList automatically (moves must preserve it).
    expect(data.inWatchList).toBe(true);
    expect(data.bucketEnteredAt).toBeInstanceOf(Date);
    const stamp = (data.bucketEnteredAt as Date).getTime();
    expect(stamp).toBeGreaterThanOrEqual(before);
    expect(stamp).toBeLessThanOrEqual(after);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/movies/[id] — flip-aware
// ─────────────────────────────────────────────────────────────────────────────

describe('PATCH /api/movies/[id] — bucketEnteredAt flip detection', () => {
  function seedExistingRow(opts: {
    inWishList: boolean;
    posterPathOverride?: string | null;
  }) {
    const mi = makeMediaItem(603);
    const row = {
      id: 'um_existing', userId: USER_ID, mediaItemId: mi.id,
      inWatchList: true, inWishList: opts.inWishList,
      filePath: null,
      posterPathOverride: opts.posterPathOverride ?? null,
      bucketEnteredAt: new Date('2026-04-01T00:00:00.000Z'),
      createdAt: new Date('2026-04-01T00:00:00.000Z'),
      updatedAt: new Date('2026-04-01T00:00:00.000Z'),
      mediaItem: mi,
    };
    vi.mocked(prisma.userMedia.findFirst).mockResolvedValue(row as never);
    vi.mocked(prisma.userMedia.update).mockImplementation(
      (async ({ data }: { data: Record<string, unknown> }) => ({
        ...row, ...data, mediaItem: mi,
      })) as never,
    );
    return row;
  }

  async function callPatch(body: Record<string, unknown>) {
    return PATCH(
      new NextRequest(`${ORIGIN}/api/movies/tmdb-movie-603`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: 'tmdb-movie-603' }) },
    );
  }

  it('stamps bucketEnteredAt when inWishList actually flips (true → false)', async () => {
    seedExistingRow({ inWishList: true });

    const res = await callPatch({ inWishList: false });

    expect(res.status).toBe(200);
    const data = vi.mocked(prisma.userMedia.update).mock.calls[0][0].data;
    expect(data.bucketEnteredAt).toBeInstanceOf(Date);
  });

  it('move (inWishList-only body) preserves the marker — does NOT write inWatchList', async () => {
    // Single move from the dashboard sends `{ inWishList }` only. The route
    // must update the bucket without touching inWatchList, so the orthogonal
    // watch marker survives the move. (Mirror of the client change that
    // dropped `inWatchList: true` from handleMove's PATCH body.)
    seedExistingRow({ inWishList: true });

    const res = await callPatch({ inWishList: false });

    expect(res.status).toBe(200);
    const data = vi.mocked(prisma.userMedia.update).mock.calls[0][0].data;
    expect(data.inWishList).toBe(false);
    expect(data.inWatchList).toBeUndefined();
  });

  it('stamps bucketEnteredAt on the reverse flip (false → true) too', async () => {
    seedExistingRow({ inWishList: false });

    await callPatch({ inWishList: true });

    const data = vi.mocked(prisma.userMedia.update).mock.calls[0][0].data;
    expect(data.bucketEnteredAt).toBeInstanceOf(Date);
  });

  it('does NOT stamp when inWishList is sent with the SAME value (idempotent)', async () => {
    seedExistingRow({ inWishList: false });

    await callPatch({ inWishList: false });

    const data = vi.mocked(prisma.userMedia.update).mock.calls[0][0].data;
    expect(data.bucketEnteredAt).toBeUndefined();
  });

  it('does NOT stamp when only posterPathOverride changes', async () => {
    seedExistingRow({ inWishList: false, posterPathOverride: null });

    await callPatch({ posterPathOverride: '/abc123.jpg' });

    const data = vi.mocked(prisma.userMedia.update).mock.calls[0][0].data;
    expect(data.posterPathOverride).toBe('/abc123.jpg');
    expect(data.bucketEnteredAt).toBeUndefined();
  });

  it('does NOT stamp when only inWatchList changes', async () => {
    seedExistingRow({ inWishList: false });

    await callPatch({ inWatchList: false });

    const data = vi.mocked(prisma.userMedia.update).mock.calls[0][0].data;
    expect(data.inWatchList).toBe(false);
    expect(data.bucketEnteredAt).toBeUndefined();
  });

  // ── Regression for the original bug ──────────────────────────────────────
  it('regression: 5-day-old wishlist row moved to Nest gets a fresh stamp', async () => {
    // Original symptom: title was wishlisted 5 days ago (createdAt = -5d),
    // moved to Nest "today". With the old code, Recent 24h would miss it
    // because createdAt was 5d ago. Asserts that the PATCH advances
    // bucketEnteredAt to ~now, restoring the user-expected semantics.
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000);
    const mi = makeMediaItem(603);
    const row = {
      id: 'um_legacy', userId: USER_ID, mediaItemId: mi.id,
      inWatchList: true, inWishList: true,    // ← in Wishlist
      filePath: null, posterPathOverride: null,
      bucketEnteredAt: fiveDaysAgo,           // ← stale
      createdAt: fiveDaysAgo,                 // ← also stale
      updatedAt: fiveDaysAgo,
      mediaItem: mi,
    };
    vi.mocked(prisma.userMedia.findFirst).mockResolvedValue(row as never);
    vi.mocked(prisma.userMedia.update).mockResolvedValue({
      ...row, inWishList: false, mediaItem: mi,
    } as never);

    const before = Date.now();
    await callPatch({ inWishList: false });   // Wishlist → Nest
    const after = Date.now();

    const data = vi.mocked(prisma.userMedia.update).mock.calls[0][0].data;
    expect(data.inWishList).toBe(false);
    expect(data.bucketEnteredAt).toBeInstanceOf(Date);
    const stamp = (data.bucketEnteredAt as Date).getTime();
    expect(stamp).toBeGreaterThanOrEqual(before);
    expect(stamp).toBeLessThanOrEqual(after);
    // And critically: the stamp is within the Recent 24h window relative
    // to "now", regardless of how stale the original createdAt was.
    expect(stamp).toBeGreaterThan(Date.now() - 86_400_000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/movies/move/bulk — unconditional stamp
// ─────────────────────────────────────────────────────────────────────────────

describe('POST /api/movies/move/bulk — bucketEnteredAt unconditional', () => {
  it('passes bucketEnteredAt: Date in the updateMany data block', async () => {
    vi.mocked(prisma.userMedia.findMany).mockResolvedValue(
      [{ id: 'um_a' }, { id: 'um_b' }] as never,
    );
    vi.mocked(prisma.userMedia.updateMany).mockResolvedValue({ count: 2 } as never);

    const before = Date.now();
    const res = await POST_BULK_MOVE(new NextRequest(`${ORIGIN}/api/movies/move/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromWishList: true,
        ids:          ['tmdb-movie-603', 'tmdb-movie-604'],
      }),
    }));
    const after = Date.now();

    expect(res.status).toBe(200);
    expect(prisma.userMedia.updateMany).toHaveBeenCalledTimes(1);
    const call = vi.mocked(prisma.userMedia.updateMany).mock.calls[0][0];
    expect(call.data.inWishList).toBe(false);
    // A move changes ONLY the bucket — inWatchList is the orthogonal marker
    // and must be preserved, so the updateMany must NOT write it.
    expect(call.data.inWatchList).toBeUndefined();
    expect(call.data.bucketEnteredAt).toBeInstanceOf(Date);
    const stamp = (call.data.bucketEnteredAt as Date).getTime();
    expect(stamp).toBeGreaterThanOrEqual(before);
    expect(stamp).toBeLessThanOrEqual(after);
  });

  it('returns 0 without touching updateMany when there are no matching rows', async () => {
    vi.mocked(prisma.userMedia.findMany).mockResolvedValue([] as never);

    const res = await POST_BULK_MOVE(new NextRequest(`${ORIGIN}/api/movies/move/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromWishList: true, ids: ['tmdb-movie-999'] }),
    }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ moved: 0 });
    expect(prisma.userMedia.updateMany).not.toHaveBeenCalled();
  });
});
