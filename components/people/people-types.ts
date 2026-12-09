import type { TLibraryStatus } from '@/types/library-status';

export type SearchSource = 'db' | 'tmdb';

export type SearchResult = {
  id?: string;
  tmdbPersonId: number;
  name: string;
  profilePath: string | null;
  knownForDept: string | null;
};

export type PersonDetails = {
  tmdbPersonId: number;
  name: string;
  originalName: string | null;
  biography: string | null;
  knownForDepartment: string | null;
  gender: number | null;
  birthday: string | null;
  deathday: string | null;
  placeOfBirth: string | null;
  profilePath: string | null;
  homepage: string | null;
  popularity: number | null;
  alsoKnownAs: string[];
  imdbId: string | null;
};

type LibraryStatus = {
  mediaItemId: string | null;
  userMediaId: string | null;
  inLibrary: boolean;
  inWatchList: boolean;
  inWishList: boolean;
};

// The People-route wire `libraryStatus` → canonical `TLibraryStatus`: the
// per-card FALLBACK while MediaStatusStore has no entry for the title.
//
// IMPORTANT: `inNest` comes from `inLibrary`, NOT `inWatchList && !inWishList`.
// The People route (app/api/people/[id]/route.ts) treats `inWatchList` as
// non-authoritative and sets `inLibrary = hasUserMedia && !inWishList`. An
// owned credit can have `inWatchList=false`, and the other surfaces' formula
// would regress it to "Add to Nest".
export function wireToStatus(ls: LibraryStatus): TLibraryStatus {
  return { inNest: ls.inLibrary, inWishlist: ls.inWishList };
}

export type CastCredit = {
  tmdbId: number;
  mediaType: string;
  title: string;
  character: string | null;
  posterPath: string | null;
  releaseDate: string | null;
  voteAverage: number | null;
  voteCount: number | null;
  episodeCount: number | null;
  // Show's total episode count (TV only). Joined from MediaItem on the
  // API side; null for movies or when the show isn't cached. Used by
  // knownForScore to penalise guest/recurring TV roles.
  numberOfEpisodes: number | null;
  libraryStatus: LibraryStatus;
};

export type CrewCredit = {
  tmdbId: number;
  mediaType: string;
  title: string;
  job: string | null;
  department: string | null;
  posterPath: string | null;
  releaseDate: string | null;
  voteAverage: number | null;
  voteCount: number | null;
  episodeCount: number | null;
  numberOfEpisodes: number | null;
  libraryStatus: LibraryStatus;
};

export type PersonResponse = {
  source: SearchSource;
  person: PersonDetails;
  credits: { cast: CastCredit[]; crew: CrewCredit[] };
};

export type FilmoRole = {
  character: string | null;
  job: string | null;
  department: string | null;
};

export type FilmoItem = {
  key: string;
  tmdbId: number;
  mediaType: string;
  title: string;
  posterPath: string | null;
  releaseDate: string | null;
  // Per-title vote average + count — same for every role on the same
  // (mediaType, tmdbId), captured once when the item is first inserted.
  voteAverage: number | null;
  voteCount: number | null;
  episodeCount: number | null;
  // Show's total episode count (TV only) — used by knownForScore for
  // the guest-role ratio penalty.
  numberOfEpisodes: number | null;
  // Same person can hold both a cast and a crew credit on one project
  // (e.g., directed and starred), which collapses into multiple roles
  // on a single card here.
  roles: FilmoRole[];
  // libraryStatus is the same on every credit for one (mediaType, tmdbId),
  // since the matching MediaItem and UserMedia rows are shared. We capture
  // it once when the item is first inserted into the merge map.
  libraryStatus: LibraryStatus;
};

export type RoleFilter = 'all' | 'actor' | 'director' | 'writer';

export type SortMode = 'newest' | 'oldest' | 'rating' | 'knownFor';
