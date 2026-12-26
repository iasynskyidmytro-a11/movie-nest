import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/require-user';
import { prisma } from '@/lib/prisma';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { noStore } from '@/lib/no-store';

// ─── PATCH /api/account/region ────────────────────────────────────────────────
// Updates the authenticated user's region (ISO-3166-1 alpha-2). Used by the
// auto-detection flow in MediaDetails to persist the timezone-derived region
// on first load.
//
// Idempotent — the auto-detect caller fires this every browser session even
// if the region hasn't changed; the resulting prisma.user.update is cheap.

const REGION_RE = /^[A-Z]{2}$/;

export const PATCH = noStore(async function PATCH(request: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSameOrigin(request)) return forbiddenResponse();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const region = (body as { region?: unknown })?.region;
  if (typeof region !== 'string' || !REGION_RE.test(region)) {
    return NextResponse.json(
      { error: 'Invalid region - expected ISO-3166-1 alpha-2 code (e.g., "UA", "US")' },
      { status: 400 },
    );
  }

  await prisma.user.update({
    where: { id: userId },
    data:  { region },
  });

  return NextResponse.json({ region });
});
