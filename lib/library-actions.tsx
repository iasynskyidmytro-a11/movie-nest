// The one place that adds a TMDB title to the library or moves it between
// Nest and Wishlist, with its toasts and error handling.
//
// Optimistic state stays with the caller, because every surface stores
// library status differently: snapshot, mutate locally, call this, roll back
// on `{ ok: false }`.
//
// Two calls for the same title while a request is in flight share one
// promise: one request, one toast. The server's P2002 recovery in
// app/api/movies/route.ts covers the races this client-side dedup cannot
// see (other tabs, other devices, retries).

import { Undo2 } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { ToastAction } from '@/components/ui/toast';
import { readApiError } from '@/lib/api-error';
import { buildLibraryId } from '@/lib/library-id';

// How long a toast with an "Undo" button stays up: long enough to notice a
// wrong click and reach the button. Other toasts keep the 5 s default.
export const UNDO_TOAST_MS = 8000;

// The "Undo" button of such a toast. Filled, so it stands out on the toast,
// which is yellow in the dark theme and pale indigo in the light one.
export function undoToastAction(onUndo: () => void) {
  return (
    <ToastAction
      altText="Undo"
      onClick={onUndo}
      className="border-transparent font-semibold bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-black dark:text-yellow-300 dark:hover:bg-zinc-800"
    >
      <Undo2 className="w-4 h-4 mr-1.5 shrink-0" />
      Undo
    </ToastAction>
  );
}

export type LibraryActionArgs = {
  tmdbId:       number;
  mediaType:    'movie' | 'tv';
  title:        string;
  // Target list. true → Wishlist; false → Nest.
  toWishlist:   boolean;
  // Whether the row already exists in the user's library (in either list).
  // Decides POST (new edge) vs PATCH (existing edge — POST would be a
  // documented no-op for an existing user/mediaItem pair and would silently
  // drop a Wishlist→Nest move).
  wasInLibrary: boolean;
  // Called after the user pressed "Undo" in the success toast AND the server
  // confirmed the reversal. Put your optimistic state back to what it was
  // before the action - the same thing you do on `{ ok: false }` - and
  // refresh whatever you refresh after a success. Without it the toast has
  // no "Undo": a reversal the surface cannot show would leave it wrong.
  onUndone?: () => void;
  // No toasts at all, and `onUndone` is ignored; a confirmed change comes
  // back with `undo` instead (see the result). For a caller that adds many
  // titles at once and reports the outcome itself, with one "Undo" for all:
  // with a toast per title only the last one would stay up.
  silent?: boolean;
};

// `undo` - only for a `silent` call the server confirmed it can reverse
// (the same rule as the toast's "Undo", see Reversal): sends the reversal,
// without a toast, and resolves to whether the server confirmed it.
export type LibraryActionResult = { ok: boolean; undo?: () => Promise<boolean> };

// What "Undo" has to send. Decided from the server's own answer, never from
// what the caller believed about the library:
//   - a POST that CREATED the row says `created: true` and is undone by
//     deleting that row. A POST that found the title already there changed
//     nothing; deleting then would destroy a row this click did not make.
//   - a PATCH that really flipped the bucket returns the date the row had
//     before (`previousBucketEnteredAt`) and is undone by flipping back with
//     that date, so the row does not come back looking newly added.
// No such confirmation, or an answer that cannot be read: no "Undo".
type Reversal =
  | { kind: 'delete' }
  | { kind: 'move-back'; bucketEnteredAt: string | null };

async function reversalOf(res: Response, wasInLibrary: boolean): Promise<Reversal | null> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;

  if (!wasInLibrary) {
    return (body as { created?: unknown }).created === true ? { kind: 'delete' } : null;
  }
  if (!('previousBucketEnteredAt' in body)) return null;
  const previous = (body as { previousBucketEnteredAt: unknown }).previousBucketEnteredAt;
  if (previous !== null && typeof previous !== 'string') return null;
  return { kind: 'move-back', bucketEnteredAt: previous };
}

// Sends the reversal; throws unless the server confirmed it.
async function sendReversal(libraryId: string, reversal: Reversal, toWishlist: boolean): Promise<void> {
  const res = reversal.kind === 'delete'
    ? await fetch(`/api/movies/${libraryId}`, { method: 'DELETE' })
    : await fetch(`/api/movies/${libraryId}`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          inWishList:      !toWishlist,
          bucketEnteredAt: reversal.bucketEnteredAt,
        }),
      });
  // A row that is already gone is in the state a delete asks for.
  const alreadyGone = reversal.kind === 'delete' && res.status === 404;
  if (!res.ok && !alreadyGone) throw new Error(`HTTP ${res.status}`);
}

// Sends the reversal. The surface is put back (`onUndone`) only after the
// server confirmed it; on anything else the surface stays as it is and the
// message does not claim an outcome that was not confirmed.
async function undoLibraryAction(
  args: LibraryActionArgs,
  libraryId: string,
  reversal: Reversal,
): Promise<void> {
  try {
    await sendReversal(libraryId, reversal, args.toWishlist);
    args.onUndone?.();
    toast({
      title: reversal.kind === 'delete'
        ? args.toWishlist ? 'Removed from Planned' : 'Removed from Nest'
        : args.toWishlist ? 'Returned to Nest' : 'Returned to Planned',
      description: args.title,
    });
  } catch (err) {
    console.error('[library-actions] undo failed:', err);
    toast({
      variant:     'destructive',
      title:       "Couldn't undo",
      description: `"${args.title}" may still be in your ${args.toWishlist ? 'Planned list' : 'nest'}.`,
    });
  }
}

// Keyed by libraryId only, not by the target list: a second action for the
// same title while the first is in flight is dropped, even if it asks for
// the other list. That is almost always a double-click; a real change of
// mind has to wait for the first response.
const inFlight = new Map<string, Promise<LibraryActionResult>>();

// Test-only: clears the map between unit tests.
export function _resetInFlightForTests(): void {
  inFlight.clear();
}

// Fires the request and shows a success/failure toast. Returns `{ ok }` so
// the caller can roll back its optimistic mutation on failure. Errors are
// caught and surfaced via toast — never re-thrown.
export async function performLibraryAction(args: LibraryActionArgs): Promise<LibraryActionResult> {
  const libraryId = buildLibraryId(args.tmdbId, args.mediaType);

  // A request for this title is already in flight: share its outcome.
  const inFlightPromise = inFlight.get(libraryId);
  if (inFlightPromise) return inFlightPromise;

  const promise = (async () => {
    try {
    // A move writes only the bucket. `inWatchList` is a separate marker and
    // must survive the move, so it is left out: PATCH /api/movies/[id]
    // updates it only when present. A first add still defaults it to true
    // on POST.
    const res = args.wasInLibrary
      ? await fetch(`/api/movies/${libraryId}`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            inWishList:  args.toWishlist,
          }),
        })
      : await fetch('/api/movies', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            id:         libraryId,
            mediaType:  args.mediaType,
            // Legacy field that POST /api/movies still accepts; kept so
            // every add path sends the same body.
            type:      args.mediaType === 'tv' ? 'series' : 'movie',
            inWishList: args.toWishlist,
          }),
        });
    if (!res.ok) {
      throw new Error((await readApiError(res)) ?? `HTTP ${res.status}`);
    }

    // "Undo" is offered only when the surface can show the reversal
    // (`onUndone`) and the server confirmed there is something to reverse.
    if (args.silent) {
      const reversal = await reversalOf(res, args.wasInLibrary);
      if (!reversal) return { ok: true };
      return {
        ok:   true,
        undo: () => sendReversal(libraryId, reversal, args.toWishlist).then(
          () => true,
          (err: unknown) => {
            console.error('[library-actions] undo failed:', err);
            return false;
          },
        ),
      };
    }
    const reversal = args.onUndone ? await reversalOf(res, args.wasInLibrary) : null;
    let undoStarted = false;

    const isMove = args.wasInLibrary && !args.toWishlist;
    toast({
      title: isMove
        ? 'Moved to Nest!'
        : args.toWishlist
          ? 'Added to Planned!'
          : 'Added to Nest!',
      description: (
        <>
          <strong>{args.title}</strong>{' '}
          {isMove ? 'has been moved to' : 'has been added to'} your{' '}
          {args.toWishlist ? 'Planned list' : 'nest'}
        </>
      ),
      ...(reversal && {
        duration: UNDO_TOAST_MS,
        action:   undoToastAction(() => {
          if (undoStarted) return;
          undoStarted = true;
          void undoLibraryAction(args, libraryId, reversal);
        }),
      }),
    });
    return { ok: true };
  } catch (err) {
    console.error('[library-actions] request failed:', err);
    if (args.silent) return { ok: false };
    toast({
      variant: 'destructive',
      title: args.toWishlist
        ? 'Failed to add to Planned'
        : args.wasInLibrary
          ? 'Failed to move to nest'
          : 'Failed to add to nest',
      description: err instanceof Error ? err.message : 'An unknown error occurred.',
    });
    return { ok: false };
  }
  })().finally(() => {
    // Cleared on success and on failure, so the next action can go through.
    inFlight.delete(libraryId);
  });

  inFlight.set(libraryId, promise);
  return promise;
}
