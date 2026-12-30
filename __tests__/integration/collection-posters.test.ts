import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { signedInAs, jsonRequest } from '../helpers/route-call';

// GET /api/collections/[id]/posters: an empty list that was read is an answer, a
// list that was never read is not. The service and its rules are real; the
// database and TMDb's answer are not.

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/rate-limit', () => ({ limitRefusal: async () => null }));
vi.mock('@/lib/prisma', () => ({
  prisma: { movieCollection: { findUnique: vi.fn(), upsert: vi.fn() }, mediaItem: { findMany: vi.fn(async () => []) } },
}));
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  getCollection: vi.fn(),
}));

import { GET } from '@/app/api/collections/[id]/posters/route';
import { prisma } from '@/lib/prisma';
import { getCollection } from '@/lib/tmdb';

const { movieCollection } = prisma;
const stored = (postersJson: [] | null) =>
  vi.mocked(movieCollection.findUnique, { partial: true }).mockResolvedValue({ id: 10, posterPath: '/current.jpg', postersJson, partsJson: [{ tmdbId: 1 }], tmdbDeletedAt: null, syncedAt: new Date() });
const ask = () => GET(jsonRequest('GET', '/api/collections/10/posters'), { params: Promise.resolve({ id: '10' }) });

beforeEach(() => {
  vi.clearAllMocks();
  signedInAs('user_test_posters');
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.mocked(console.warn).mockRestore();
  vi.mocked(console.error).mockRestore();
});

describe('GET /api/collections/[id]/posters, no poster to choose from', () => {
  it('TMDb said that there are none: the current poster alone, and TMDb is not asked again', async () => {
    stored([]);

    const res = await ask();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ posters: [{ filePath: '/current.jpg' }] });
    expect(getCollection).not.toHaveBeenCalled();
  });

  it('the list was never read, and the answer cannot be read either: 502, which no browser keeps', async () => {
    stored(null);
    vi.mocked(getCollection).mockResolvedValue({ id: 10, name: 'A Franchise', poster_path: '/current.jpg', backdrop_path: null, parts: [] });

    const res = await ask();

    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBeNull();
    expect(movieCollection.upsert).not.toHaveBeenCalled();
  });
});
