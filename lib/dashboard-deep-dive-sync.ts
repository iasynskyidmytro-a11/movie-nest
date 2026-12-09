// Pure helpers for the Dashboard's DeepDive status listener
// (components/dashboard.tsx), kept out of the component so they can be
// unit-tested. The race handling (in-flight de-dupe, re-checking the latest
// status after a fetch) is stateful and stays in the component
// (docs/architecture/deep-dive-navigation.md).

import type { MovieFromSearch } from '@/types/movie';
import type { TLibraryStatus } from '@/types/library-status';

export type DashboardMode = 'nest' | 'wishlist';

/**
 * Does the status fit the current Dashboard bucket? `/nest` shows `inNest`,
 * `/wishlist` shows `inWishlist`; a both-false status (removed from the
 * library) fits neither. The listener uses it to patch-or-remove rows
 * already in `localMedia` (false -> remove) and to hydrate-or-skip rows not
 * in it (true -> fetch).
 */
export function belongsToDashboardMode(
  status: TLibraryStatus,
  mode:   DashboardMode,
): boolean {
  if (!status.inNest && !status.inWishlist) return false;
  return mode === 'nest' ? status.inNest : status.inWishlist;
}

/**
 * `TLibraryStatus` -> the wire fields `MovieFromSearch` carries. It has no
 * `inLibrary` (the Dashboard derives it from `inWatchList && !inWishList`),
 * so the result is narrower than `mediaStatusToCollectionPartFields`
 * (contexts/deep-dive-context.tsx). `inWishlist` wins when both flags are
 * true (malformed input; they are exclusive in normal operation).
 */
export function statusToDashboardWireFields(
  status: TLibraryStatus,
): Pick<MovieFromSearch, 'inWatchList' | 'inWishList'> {
  if (status.inWishlist) return { inWatchList: true,  inWishList: true  };
  if (status.inNest)     return { inWatchList: true,  inWishList: false };
  return                       { inWatchList: false, inWishList: false };
}

/**
 * The row the Dashboard inserts into `localMedia` when a status event
 * arrives for a title it does not show yet (fetch-on-miss). The payload of
 * `/api/media/{mediaType}/{tmdbId}` is user-agnostic (both flags false,
 * `createdAt` null), so it gets:
 *   - the event's wire fields, so the right badge shows at once, not "Add";
 *   - `createdAt` / `bucketEnteredAt` = `nowIso` when missing, so the row
 *     shows in the "Recent" filters until a reload brings the real ones.
 */
export function buildHydratedDashboardItem(
  payload:     MovieFromSearch,
  eventStatus: TLibraryStatus,
  nowIso:      string,
): MovieFromSearch {
  return {
    ...payload,
    ...statusToDashboardWireFields(eventStatus),
    createdAt:       payload.createdAt       ?? nowIso,
    bucketEnteredAt: payload.bucketEnteredAt ?? nowIso,
  };
}
