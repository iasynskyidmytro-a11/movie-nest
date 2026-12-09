import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { limitRefusal } from '@/lib/rate-limit';
import { ipLimitKey } from '@/lib/client-ip';
import { noStore } from '@/lib/no-store';

// ─── PATCH /api/account/nickname ─────────────────────────────────────────────
// Updates the authenticated user's display nickname. `null` clears it; the
// header falls back to OAuth `name` then email-prefix. Disallowed characters
// are REJECTED (not silently stripped) so callers see a real error instead of
// silently storing a different value than what was submitted.

const NICKNAME_RE      = /^[\p{L}\p{N} ._-]+$/u;
const NICKNAME_MAX_LEN = 30;

export const PATCH = noStore(async function PATCH(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSameOrigin(request)) return forbiddenResponse();

  // 429 when the limit refuses; 503 when it could not be checked - also
  // when the caller's network address cannot be worked out.
  const refusal = await limitRefusal(() => ipLimitKey('nickname:update', request.headers), 10, 15 * 60 * 1000);
  if (refusal) return refusal;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const raw = (body as { nickname?: unknown })?.nickname;

  let nickname: string | null;
  if (raw === null) {
    nickname = null;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      nickname = null;
    } else if (trimmed.length > NICKNAME_MAX_LEN) {
      return NextResponse.json(
        { error: `Nickname too long - max ${NICKNAME_MAX_LEN} characters` },
        { status: 400 },
      );
    } else if (!NICKNAME_RE.test(trimmed)) {
      return NextResponse.json(
        { error: 'Nickname contains disallowed characters - letters, digits, spaces, ".", "_" and "-" only' },
        { status: 400 },
      );
    } else {
      nickname = trimmed;
    }
  } else {
    return NextResponse.json(
      { error: 'Invalid body - expected { nickname: string | null }' },
      { status: 400 },
    );
  }

  try {
    await prisma.user.update({
      where: { id: session.user.id },
      data:  { nickname },
    });
  } catch (err) {
    console.error('[api/account/nickname] DB update failed', err);
    return NextResponse.json({ error: 'Failed to update nickname' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, nickname });
});
