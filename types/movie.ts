export interface PeopleLink {
  id: string;
  tmdbPersonId: number;
  name: string;
  profilePath: string | null;
}

export interface CastLink extends PeopleLink {
  character: string | null;
}

export interface MoviePeople {
  directors: PeopleLink[];
  writers:   PeopleLink[];
  cast:      CastLink[];
  creators:  PeopleLink[];
}

// Slim TMDb-collection reference stored on MediaItem.collectionJson: only the
// indicator for the MediaDetails Franchise row (id, name, optional artwork);
// the parts live behind GET /api/collections/[id]. Movies only: TV rows always
// have null. See docs/project-context/FEATURES.md, § 9.
export interface CollectionJson {
  id: number;
  name: string;
  posterPath: string | null;
  backdropPath: string | null;
  // Parts whose releaseDate is well-formed and <= today (as the
  // `released_parts` CTE in lib/franchises-service.ts). Set only on the slim
  // /nest + /wishlist payload (`attachFranchiseReleasedCounts` in
  // lib/format-user-media.ts), undefined elsewhere. The dashboard franchise
  // filter treats undefined as 0, so a collection not cached yet stays out of
  // the dropdown until its MovieCollection row exists; MediaDetails shows the
  // Franchise chip at >= 2 without a request and probes the API otherwise.
  releasedPartsCount?: number;
}

export interface MovieFromSearch {
  id: string;
  title: string;
  year?: string;
  runtime?: string;
  genre?: string;
  director?: string;
  writer?: string;
  actors?: string;
  plot?: string;
  country?: string;
  awards?: string;
  poster?: string;
  imdbRating?: string;
  type?: string;
  // TMDb fields
  tmdbId?: number | null;
  imdbId?: string | null;
  originalTitle?: string | null;
  overview?: string | null;
  releaseDate?: string | null;
  posterPath?: string | null;
  backdropPath?: string | null;
  // The user's frame behind the details pane (/nest, /wishlist), or null for
  // the title's own `backdropPath`. Only on the full details of a library row.
  backdropPathOverride?: string | null;
  // The user turned that background off for this title: no frame behind the
  // pane. Only on the full details of a library row; absent means false.
  backdropHidden?: boolean;
  tmdbRating?: number | null;
  tmdbVoteCount?: number | null;
  mediaType?: string | null;
  originalLanguage?: string | null;
  // Franchise reference: the slim shape for movies in a TMDb collection, null
  // for standalone films and all TV. Drives the MediaDetails Franchise row.
  collectionJson?: CollectionJson | null;
  // Trailer metadata
  trailerSite?:        string | null;
  trailerKey?:         string | null;
  trailerType?:        string | null;
  trailerName?:        string | null;
  trailerOfficial?:    boolean | null;
  trailerPublishedAt?: string | null;
  // Enrichment
  tagline?:             string | null;
  productionCompanies?: string | null;
  budget?:              number | null;
  revenue?:             number | null;
  // TV-only
  numberOfSeasons?:     number | null;
  numberOfEpisodes?:    number | null;
  episodeRunTime?:      number | null;

  inWatchList: boolean;
  inWishList: boolean;

  people?: MoviePeople | null;

  // ISO timestamp of when the user added this title to their library.
  // Optional because search results / external sources don't carry it.
  createdAt?: string | null;

  // ISO timestamp of when this row last entered its current bucket
  // (Nest or Wishlist). Set on insert and on every actual `inWishList`
  // flip; the Recent 24h/7d/30d filter reads this with `?? createdAt`
  // as a legacy fallback. Optional for the same reason as `createdAt`.
  bucketEnteredAt?: string | null;

  // ISO timestamp set when TMDb has removed this title; cleared back to
  // null on the next successful refresh. See `docs/project-context/DATABASE.md`,
  // "Soft-delete", for the filtering rules.
  tmdbDeletedAt?: string | null;
}

export type FilterType = 'all' | 'movies' | 'series' | 'watchlist' | 'watched' | 'recent';
export type RecentWindow = '24h' | '7d' | '30d';
// What Random Pick chooses from: the Watchlist titles of the list, or all of it.
export type PickerMode = 'watchlist' | 'filtered';