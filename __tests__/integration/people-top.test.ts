import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/people-leaderboard', () => ({
  getTopPeople: vi.fn(),
}));

import { GET } from '@/app/api/people/top/route';
import { getServerSession } from 'next-auth';
import { getTopPeople, type TopPerson } from '@/lib/people-leaderboard';

const BASE_URL = 'http://localhost:3000';
const USER_ID = 'user_test_abc';

beforeEach(() => {
  vi.clearAllMocks();
});

function setSession() {
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: USER_ID } } as any);
}

function makeRequest(qs: string) {
  return new NextRequest(`${BASE_URL}/api/people/top?${qs}`);
}

function makePerson(i: number): TopPerson {
  return {
    id:             `p${i}`,
    tmdbPersonId:   100 + i,
    name:           `Person ${i}`,
    profilePath:    `/p${i}.jpg`,
    knownForDept:   'Directing',
    score:          1000 - i,
    topAppearances: 20 - i,
    bestRank:       i,
  };
}

describe('GET /api/people/top', () => {
  it('returns top directors with limit=5 (status 200, array length ≤ 5)', async () => {
    setSession();
    const fixture = Array.from({ length: 5 }, (_, i) => makePerson(i + 1));
    vi.mocked(getTopPeople).mockResolvedValueOnce(fixture);

    const res = await GET(makeRequest('role=director&limit=5'));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.role).toBe('director');
    expect(body.results).toHaveLength(5);
    expect(body.results.length).toBeLessThanOrEqual(5);
    expect(body.results[0]).toMatchObject({
      id: 'p1',
      name: 'Person 1',
      score: 999,
    });
    expect(getTopPeople).toHaveBeenCalledWith('director', 5);
  });

  it('defaults limit to 20 when omitted', async () => {
    setSession();
    vi.mocked(getTopPeople).mockResolvedValueOnce([]);

    const res = await GET(makeRequest('role=actor'));

    expect(res.status).toBe(200);
    expect(getTopPeople).toHaveBeenCalledWith('actor', 20);
  });

  it('rejects unauthenticated requests with 401', async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce(null);

    const res = await GET(makeRequest('role=director'));

    expect(res.status).toBe(401);
    expect(getTopPeople).not.toHaveBeenCalled();
  });

  it('rejects invalid role with 400', async () => {
    setSession();

    const res = await GET(makeRequest('role=writer'));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/role/i);
    expect(getTopPeople).not.toHaveBeenCalled();
  });

  it('rejects missing role with 400', async () => {
    setSession();

    const res = await GET(makeRequest(''));

    expect(res.status).toBe(400);
    expect(getTopPeople).not.toHaveBeenCalled();
  });

  it('rejects limit outside 1..50 with 400', async () => {
    setSession();

    const tooLow  = await GET(makeRequest('role=director&limit=0'));
    const tooHigh = await GET(makeRequest('role=director&limit=51'));
    const garbage = await GET(makeRequest('role=director&limit=abc'));

    expect(tooLow.status).toBe(400);
    expect(tooHigh.status).toBe(400);
    expect(garbage.status).toBe(400);
    expect(getTopPeople).not.toHaveBeenCalled();
  });

  it('returns 500 with safe error message when helper throws', async () => {
    setSession();
    vi.mocked(getTopPeople).mockRejectedValueOnce(new Error('DB exploded'));

    const res = await GET(makeRequest('role=director&limit=10'));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('Failed to load top people leaderboard');
    // No internal details leaked.
    expect(JSON.stringify(body)).not.toContain('DB exploded');
  });
});
