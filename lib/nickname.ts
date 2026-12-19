// The rule of a nickname, for every place on the server that takes one from
// the browser: PATCH /api/account/nickname stores it, the `jwt` callback of
// lib/auth.ts puts it into the session token.

export const NICKNAME_MAX_LEN = 30;
const NICKNAME_RE = /^[\p{L}\p{N} ._-]+$/u;

export type NicknameCheck =
  | { ok: true; nickname: string | null }
  | { ok: false; reason: 'not-a-nickname' | 'too-long' | 'characters' };

/** `null` and an empty text both mean "no nickname". Nothing is stripped but the spaces around it. */
export function checkNickname(raw: unknown): NicknameCheck {
  if (raw === null) return { ok: true, nickname: null };
  if (typeof raw !== 'string') return { ok: false, reason: 'not-a-nickname' };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, nickname: null };
  if (trimmed.length > NICKNAME_MAX_LEN) return { ok: false, reason: 'too-long' };
  if (!NICKNAME_RE.test(trimmed)) return { ok: false, reason: 'characters' };
  return { ok: true, nickname: trimmed };
}
