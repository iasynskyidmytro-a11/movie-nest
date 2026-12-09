import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import {
  getTopPeople,
  type Role,
  type TopPerson,
} from '@/lib/people-leaderboard';

// ─── GET /api/people/top ──────────────────────────────────────────────────────
// Returns the top N people for a role (director | actor), ranked by
// SUM(101 - TopMovieRanking.rank) across all their credits. Backed by an
// in-memory cache (1-hour TTL) inside lib/people-leaderboard.ts —
// no Redis, no schema, no cron.

const ALLOWED_LIMITS_MIN = 1;
const ALLOWED_LIMITS_MAX = 50;
const DEFAULT_LIMIT      = 20;

export async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const roleRaw  = searchParams.get('role');
  const limitRaw = searchParams.get('limit');

  if (roleRaw !== 'director' && roleRaw !== 'actor') {
    return NextResponse.json(
      { error: 'Invalid role - expected "director" or "actor"' },
      { status: 400 },
    );
  }
  const role: Role = roleRaw;

  let limit = DEFAULT_LIMIT;
  if (limitRaw != null) {
    const parsed = parseInt(limitRaw, 10);
    if (
      !Number.isInteger(parsed) ||
      parsed < ALLOWED_LIMITS_MIN ||
      parsed > ALLOWED_LIMITS_MAX
    ) {
      return NextResponse.json(
        { error: `Invalid limit - expected integer ${ALLOWED_LIMITS_MIN}..${ALLOWED_LIMITS_MAX}` },
        { status: 400 },
      );
    }
    limit = parsed;
  }

  try {
    const results: TopPerson[] = await getTopPeople(role, limit);
    return NextResponse.json({ role, results });
  } catch (err) {
    console.error('[people/top] failed:', err);
    return NextResponse.json(
      { error: 'Failed to load top people leaderboard' },
      { status: 500 },
    );
  }
}
