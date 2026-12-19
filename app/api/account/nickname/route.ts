import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isSameOrigin, forbiddenResponse } from '@/lib/request-security';
import { limitRefusal } from '@/lib/rate-limit';
import { ipLimitKey } from '@/lib/client-ip';
import { noStore } from '@/lib/no-store';
import { checkNickname, NICKNAME_MAX_LEN } from '@/lib/nickname';

// ─── PATCH /api/account/nickname ─────────────────────────────────────────────
// Updates the authenticated user's display nickname. `null` clears it; the
// header falls back to OAuth `name` then email-prefix. Disallowed characters
// are REJECTED (not silently stripped) so callers see a real error instead of
// silently storing a different value than what was submitted.

const REFUSALS = {
  'not-a-nickname': 'Invalid body - expected { nickname: string | null }',
  'too-long':       `Nickname too long - max ${NICKNAME_MAX_LEN} characters`,
  'characters':     'Nickname contains disallowed characters - letters, digits, spaces, ".", "_" and "-" only',
};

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

  const checked = checkNickname((body as { nickname?: unknown } | null)?.nickname);
  if (!checked.ok) {
    return NextResponse.json({ error: REFUSALS[checked.reason] }, { status: 400 });
  }
  const { nickname } = checked;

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
