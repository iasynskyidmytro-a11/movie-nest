import { describe, it, expect, vi, beforeEach } from 'vitest';
import { signedInAs, jsonRequest } from '../helpers/route-call';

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
  getOrCreateMediaItem: vi.fn(),
  fetchPeopleForMedia:  vi.fn(async () => null),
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
import { prisma }             from '@/lib/prisma';
import { getOrCreateMediaItem } from '@/lib/media-item-service';

// ── Constants & helpers ──────────────────────────────────────────────────────

const USER_ID = 'user_test_bucket';

// The catalog row of the title. The mapper of the answer reads many more
// fields; they may be missing here, because the tests assert on what was
// passed to the prisma writes, not on the shape of the response body.
const makeMediaItem = (tmdbId: number) => ({ id: `mi_${tmdbId}_movie`, tmdbId, mediaType: 'movie', title: 'Test Title' });

beforeEach(() => {
  vi.clearAllMocks();
  signedInAs(USER_ID);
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
    const res = await POST_ADD(jsonRequest('POST', '/api/movies', { id: 'tmdb-movie-603', inWishList: false }));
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

  const callPatch = (body: Record<string, unknown>) =>
    PATCH(jsonRequest('PATCH', '/api/movies/tmdb-movie-603', body), { params: Promise.resolve({ id: 'tmdb-movie-603' }) });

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
    const res = await POST_BULK_MOVE(jsonRequest('POST', '/api/movies/move/bulk', {
      fromWishList: true,
      ids:          ['tmdb-movie-603', 'tmdb-movie-604'],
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

    const res = await POST_BULK_MOVE(jsonRequest('POST', '/api/movies/move/bulk', { fromWishList: true, ids: ['tmdb-movie-999'] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ moved: 0 });
    expect(prisma.userMedia.updateMany).not.toHaveBeenCalled();
  });
});
