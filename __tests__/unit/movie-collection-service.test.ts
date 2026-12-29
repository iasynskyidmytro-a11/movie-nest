import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MovieCollection } from '@prisma/client';

vi.mock('@/lib/prisma', () => ({
  prisma: { movieCollection: { findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() } },
}));

vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  getCollection: vi.fn(),
}));

import { getCollectionWithRefresh } from '@/lib/movie-collection-service';
import { prisma } from '@/lib/prisma';
import { getCollection, TmdbHttpError } from '@/lib/tmdb';

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

const ANSWER = { id: 10, name: 'A Franchise', parts: [] };

/** The stored row of the franchise. */
const stored = (row: Partial<MovieCollection>) =>
  vi.mocked(prisma.movieCollection.findUnique, { partial: true }).mockResolvedValue({ id: 10, name: 'A Franchise', tmdbDeletedAt: null, ...row });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCollection).mockResolvedValue(ANSWER);
  vi.mocked(prisma.movieCollection.upsert, { partial: true }).mockResolvedValue({ id: 10 });
  vi.mocked(prisma.movieCollection.update, { partial: true }).mockResolvedValue({ id: 10 });
});

describe('getCollectionWithRefresh, a franchise TMDb no longer has', () => {
  it('is marked as deleted and keeps the date of its last full answer', async () => {
    stored({ syncedAt: daysAgo(31) });
    vi.mocked(getCollection).mockRejectedValue(new TmdbHttpError(404, '/collection/10'));

    expect(await getCollectionWithRefresh(10)).toEqual({ kind: 'not_found', outcome: 'no_row_404' });

    expect(prisma.movieCollection.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { tmdbDeletedAt: expect.any(Date) } });
    expect(prisma.movieCollection.upsert).not.toHaveBeenCalled();
  });

  // Without this an old `syncedAt` would send a request to TMDb on every read.
  it('is not asked for again within 30 days of the 404, however old its last answer is', async () => {
    stored({ syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(29) });

    expect(await getCollectionWithRefresh(10, { allowSoftDeleted: true })).toMatchObject({ kind: 'soft_deleted', outcome: 'cached_soft_deleted' });
    expect(getCollection).not.toHaveBeenCalled();
  });

  it('is asked for again after 30 days, and an answer brings it back', async () => {
    stored({ syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(31) });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'updated' });

    expect(vi.mocked(prisma.movieCollection.upsert).mock.calls[0][0].update).toMatchObject({ syncedAt: expect.any(Date), tmdbDeletedAt: null });
  });
});

describe('getCollectionWithRefresh, an answer that is not about the franchise', () => {
  it.each([
    ['another franchise', { ...ANSWER, id: 11 },         'TMDb answer for collection 10 is about 11'],
    ['no id',             { name: 'A Franchise' },       'TMDb answer for collection 10 is about no id'],
    ['an empty name',     { ...ANSWER, name: '' },       'TMDb answer for collection 10 has no name'],
    ['null',              null as never,                 'TMDb answer for collection 10 is about no id'],
  ])('%s: throws, the stored row and its dates stay', async (_what, answer, message) => {
    stored({ syncedAt: daysAgo(31) });
    vi.mocked(getCollection).mockResolvedValue(answer);

    await expect(getCollectionWithRefresh(10)).rejects.toThrow(message);
    expect(prisma.movieCollection.upsert).not.toHaveBeenCalled();
    expect(prisma.movieCollection.update).not.toHaveBeenCalled();
  });
});
