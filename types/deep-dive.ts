import type { MovieFromSearch } from '@/types/movie';
import type { CollectionPayload } from '@/types/collection';
import type { RecommendationsPayload } from '@/types/recommendations';
import type { TLibraryStatus } from '@/types/library-status';
import type {
  TopByYearResponse,
  SortKey,
} from '@/components/top-movies/top-movie-card';

// Types of the DeepDive modal stack: one dialog the user drills through
// (movie → franchise → other movie → …) with a back button. The runtime lives
// in `contexts/deep-dive-context.tsx`; this module holds only the types, so
// consumers can import them without the React implementation.

export type TDeepDiveEntry =
  | {
      kind:           'movie';
      id:             number;
      mediaType:      'movie' | 'tv';
      // Library status known where the entry is pushed. Needed because
      // /api/media/[type]/[id] is user-agnostic (`formatMediaItem` always
      // returns inWatchList/inWishList = false), so owned titles would offer
      // "Add to Nest". Optional: without it the body falls back to that
      // false/false. Optimistic updates patch this field via replaceCurrent,
      // not resolvedData: catalog data and user state stay apart.
      initialStatus?: TLibraryStatus;
      resolvedData?:  MovieFromSearch;
    }
  | {
      kind:          'collection';
      id:            number;
      resolvedData?: CollectionPayload;
    }
  | {
      // Movie ranking for one release year ("Top 10 of {year}" pill). `sort`
      // is on the entry because /api/movies/top-by-year returns 400 without
      // it, and so a sort choice survives back-navigation. A sort flip swaps
      // the entry via replaceCurrent (resolvedData cleared → re-fetch).
      kind:          'topByYear';
      year:          string;
      sort:          SortKey;
      resolvedData?: TopByYearResponse;
    }
  | {
      // TV ranking for a single decade (decade-start year as string,
      // e.g. '1990'). The window shows it by rating alone, the default
      // of /api/series/top-by-decade, so there is no `sort` here.
      kind:          'topByDecade';
      decade:        string;
      resolvedData?: TopByYearResponse;
    }
  | {
      // TMDb's "more like this" list for one title; the pill shows on every
      // title, so the stack can chain title → similar → title.
      // `id` + `mediaType` identify the SOURCE title and are both required:
      // TMDb's movie and TV id spaces overlap, so the fetch guard in
      // DeepDiveModal compares the composite. `title` is on the entry so the
      // heading is right during the loading frame, before any payload exists.
      kind:          'recommendations';
      id:            number;
      mediaType:     'movie' | 'tv';
      title:         string;
      resolvedData?: RecommendationsPayload;
    };

// Parameters for `updateMovieStatusEverywhere`. Identity is COMPOSITE
// `(mediaType, tmdbId)`: TMDb's movie and TV id spaces overlap, so both fields
// are required and a tmdbId-only call won't typecheck.
export type UpdateMovieStatusParams = {
  tmdbId:    number;
  mediaType: 'movie' | 'tv';
  status:    TLibraryStatus;
};

export type TDeepDiveContext = {
  stack:   TDeepDiveEntry[];
  current: TDeepDiveEntry | null;
  isOpen:  boolean;

  push:           (entry: TDeepDiveEntry) => void;
  pop:            () => void;
  clear:          () => void;
  // Replaces stack[last] immutably; DeepDiveModal uses it to attach
  // `resolvedData` after a fetch. Callers MUST narrow on `entry.kind` AND check
  // identity (kind + id of the fetch-time entry), or a late fetch writes into
  // the wrong entry after a fast push. Returning the same reference from the
  // updater skips the replace. No-op when the stack is empty.
  replaceCurrent: (updater: (entry: TDeepDiveEntry) => TDeepDiveEntry) => void;
  // Propagates a movie's library status across the whole stack: the matching
  // movie entry's `initialStatus` and the per-part libraryStatus of collections
  // that contain it, so after Back the collection shows no stale "Add" and a
  // second click does not re-push a stale initialStatus.
  // Identity is COMPOSITE `(mediaType, tmdbId)`: a movie update must NOT touch
  // a tv entry with the same id. Collection parts have no mediaType (TMDb's
  // `belongs_to_collection` parts are always movies), so a tv update skips them.
  // Publishes through the app-level MediaStatusStore (`store.setStatus`), whose
  // fan-out patches the stack (movies, collection parts, ranking items) and
  // every mounted surface subscribed to the store. No-op when the stack is
  // empty or nothing matches.
  updateMovieStatusEverywhere: (params: UpdateMovieStatusParams) => void;
};
