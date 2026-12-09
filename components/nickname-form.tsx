'use client';

import { useState } from 'react';
import { useSession } from 'next-auth/react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';

// Backend mirror: same regex and length cap as `app/api/account/nickname/route.ts`.
// Kept in sync intentionally — if they drift, the user gets a confusing 400 from
// a value the UI just told them was fine.
const NICKNAME_RE  = /^[\p{L}\p{N} ._-]+$/u;
const NICKNAME_MAX = 30;

export function NicknameForm({ initialNickname }: { initialNickname: string | null }) {
  const { update } = useSession();
  const [saved,  setSaved]  = useState<string | null>(initialNickname);
  const [value,  setValue]  = useState<string>(initialNickname ?? '');
  const [error,  setError]  = useState<string>('');
  const [saving, setSaving] = useState(false);

  const trimmed     = value.trim();
  const becomesNull = trimmed.length === 0;
  const validLength = trimmed.length <= NICKNAME_MAX;
  const validChars  = becomesNull || NICKNAME_RE.test(trimmed);
  const nextValue   = becomesNull ? null : trimmed;
  const changed     = nextValue !== saved;
  const canSave     = changed && validLength && validChars && !saving;
  const canClear    = saved !== null && !saving;

  async function send(nickname: string | null) {
    setSaving(true);
    setError('');
    try {
      // Phase 1 — backend save. Only fetch/parse failures or non-2xx
      // responses are real "could not save" cases. The catch below is
      // scoped to this phase so a downstream `update()` throw can't
      // masquerade as a save failure.
      let savedNickname: string | null = null;
      try {
        const res = await fetch('/api/account/nickname', {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ nickname }),
        });
        const data = await res.json().catch(() => ({} as Record<string, unknown>));
        if (!res.ok) {
          const msg = typeof data?.error === 'string' ? data.error : 'Failed to update nickname.';
          setError(msg);
          toast({ variant: 'destructive', title: 'Could not update nickname', description: msg });
          return;
        }
        savedNickname = (data as { nickname?: string | null })?.nickname ?? null;
      } catch {
        // Transport-level failure BEFORE the server saw the PATCH.
        // Safe to claim the save did not happen.
        const msg = 'Network error. Please try again.';
        setError(msg);
        toast({ variant: 'destructive', title: 'Could not update nickname', description: msg });
        return;
      }

      // Phase 2 — local saved state. The DB has the new value, so the form
      // reflects it BEFORE Phase 3, whether or not the session refresh
      // succeeds.
      setSaved(savedNickname);
      setValue(savedNickname ?? '');

      // Phase 3 — NextAuth session refresh. `update()` makes its own
      // round-trip to /api/auth/session and can throw independently of the
      // PATCH. Then the JWT (and the header) is stale but the nickname IS
      // saved, so the toast is a soft "saved, refresh the page", not a
      // destructive "Could not update".
      try {
        await update({ nickname: savedNickname });
        toast({ title: savedNickname === null ? 'Nickname cleared.' : 'Nickname updated.' });
      } catch (sessionErr) {
        console.error('Failed to refresh session nickname:', sessionErr);
        toast({
          title:       savedNickname === null ? 'Nickname cleared.' : 'Nickname saved.',
          description: 'Refresh the page to update the header.',
        });
      }
    } finally {
      setSaving(false);
    }
  }

  function handleSave() {
    if (!validLength) {
      setError(`Max ${NICKNAME_MAX} characters.`);
      return;
    }
    if (!validChars) {
      setError('Allowed: letters, digits, spaces, ".", "_" and "-".');
      return;
    }
    void send(nextValue);
  }

  function handleClear() {
    void send(null);
  }

  return (
    <div className="px-4 py-3 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor="nickname-input" className="text-sm font-medium text-gray-700 dark:text-zinc-300">
          Nickname
        </label>
        <span className="text-xs text-zinc-400 dark:text-zinc-500 tabular-nums">
          {value.length} / {NICKNAME_MAX}
        </span>
      </div>
      <Input
        id="nickname-input"
        value={value}
        onChange={(e) => { setValue(e.target.value); setError(''); }}
        maxLength={NICKNAME_MAX}
        disabled={saving}
        placeholder="Choose a display name"
        autoComplete="off"
        className="bg-zinc-50 dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-sm"
      />
      {error && <p className="text-xs text-red-500">{error}</p>}
      <div className="flex gap-2 mt-1">
        <Button type="button" size="sm" onClick={handleSave} disabled={!canSave}>
          {saving ? 'Saving...' : 'Save'}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={handleClear} disabled={!canClear}>
          Clear
        </Button>
      </div>
    </div>
  );
}
