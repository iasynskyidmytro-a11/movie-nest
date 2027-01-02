// What TMDb answers, as far as the app reads it (`lib/tmdb.ts`).
//
// Nothing is checked when an answer arrives. TMDb leaves fields out and sends
// null for others, so a field is required here only where the code relies on
// it without a check; for every other one the reader says what it does
// without it. Before a row is written, the id and the name are checked in the
// details of a title, a franchise and a person, the id in the filmography of a
// person, the images and the votes in the details of a title and a franchise, that the
// budget and the revenue are there in those of a film, the entries in the lists of images and of the parts of a franchise
// (`lib/tmdb-answer.ts`), and the entries in the list of a title's videos
// (`readTrailer`); a list of images or videos that is asked for on its own, for
// its id as well. Of the site's search for titles (`lib/media-search.ts`) and for
// people (`lib/people-search.ts`), of the recommendations and of where to watch only
// that the list, or the object with the regions, is there. Of the lists that the tops
// are built from, the entries and the number of pages (`lib/ranking-service.ts`). The
// marks `adult` count only as a boolean (`lib/adult-content.ts`). Nothing else is
// checked.

export interface TmdbList<T> {
  results?:     T[];
  total_pages?: number;
}

// An entry of a search, trending, discover or recommendations list. A movie
// has `title` and `release_date`, a series `name` and `first_air_date`.
export interface TmdbListItem {
  id?:             number;
  media_type?:     string;
  title?:          string;
  name?:           string;
  overview?:       string;
  release_date?:   string;
  first_air_date?: string;
  poster_path?:    string | null;
  backdrop_path?:  string | null;
  vote_average?:   number;
  vote_count?:     number;
  popularity?:     number;
  adult?:          boolean;
}

export interface TmdbPersonListItem {
  id?:                   number;
  adult?:                boolean;
  name?:                 string;
  profile_path?:         string | null;
  known_for_department?: string | null;
  popularity?:           number;
  known_for?:            TmdbListItem[];
}

// ─── Title details ────────────────────────────────────────────────────────────

// `adult` is the flag of the person here, not the mark of the title.
interface TmdbTitlePerson {
  id:            number;
  name:          string;
  profile_path?: string | null;
  adult?:        boolean;
}

interface TmdbCrewMember extends TmdbTitlePerson {
  credit_id?:  string;
  job:         string;
  department?: string | null;
}

interface TmdbCastMember extends TmdbTitlePerson {
  credit_id?: string;
  character?: string | null;
}

// `aggregate_credits` lists a person once, with every role they played.
interface TmdbAggregateCastMember extends TmdbTitlePerson {
  roles?: { credit_id?: string; character?: string | null }[];
}

interface TmdbTitleDetails {
  id:                    number;
  adult?:                boolean;
  overview?:             string | null;
  poster_path?:          string | null;
  backdrop_path?:        string | null;
  vote_average?:         number | null;
  vote_count?:           number | null;
  genres?:               { name: string }[];
  production_countries?: { name: string }[];
  production_companies?: { name: string }[];
  original_language?:    string | null;
  tagline?:              string | null;
  external_ids?:         { imdb_id?: string | null };
}

export interface TmdbBelongsToCollection {
  id?:            number;
  name?:          string;
  poster_path?:   string | null;
  backdrop_path?: string | null;
}

export interface TmdbMovieDetails extends TmdbTitleDetails {
  title:                  string;
  original_title?:        string | null;
  release_date?:          string | null;
  runtime?:               number | null;
  budget?:                number | null;
  revenue?:               number | null;
  belongs_to_collection?: TmdbBelongsToCollection | null;
  credits?:               { cast?: TmdbCastMember[]; crew?: TmdbCrewMember[] };
}

export interface TmdbTVDetails extends TmdbTitleDetails {
  name:                string;
  original_name?:      string | null;
  first_air_date?:     string | null;
  last_air_date?:      string | null;
  in_production?:      boolean;
  status?:             string | null;
  episode_run_time?:   number[];
  number_of_seasons?:  number | null;
  number_of_episodes?: number | null;
  created_by?:         (TmdbTitlePerson & { credit_id?: string })[];
  aggregate_credits?:  { cast?: TmdbAggregateCastMember[] };
}

export interface TmdbVideo {
  site?:         string;
  key?:          string;
  type?:         string;
  name?:         string;
  official?:     boolean;
  iso_639_1?:    string | null;
  published_at?: string | null;
}

// `id` is the title's.
export interface TmdbVideos extends TmdbList<TmdbVideo> {
  id?: number;
}

export interface TmdbImage {
  file_path?:    string;
  iso_639_1?:    string | null;
  width?:        number;
  height?:       number;
  vote_average?: number;
  vote_count?:   number;
}

// `id` is the title's; the images that come inside another answer
// (`append_to_response`) have none.
export interface TmdbImages {
  id?:        number;
  posters?:   TmdbImage[];
  backdrops?: TmdbImage[];
}

// Every region at once, keyed by its ISO 3166-1 code; the route that serves
// one region reads the block inside.
export interface TmdbWatchProvidersResponse {
  id?:      number;
  results?: Record<string, unknown>;
}

// ─── Collections ──────────────────────────────────────────────────────────────

// TMDb's reference calls the name of a part `name`; the answers this app has
// stored called it `title`. This app takes an empty `release_date` for a film
// without a date; that is its own rule, not a promise of TMDb.
export interface TmdbCollectionPart {
  id?:           number;
  title?:        string;
  name?:         string;
  release_date?: string;
  poster_path?:  string | null;
  vote_average?: number;
  vote_count?:   number;
  adult?:        boolean;
}

export interface TmdbCollection {
  id?:            number;
  name?:          string;
  overview?:      string | null;
  poster_path?:   string | null;
  backdrop_path?: string | null;
  parts?:         TmdbCollectionPart[];
  images?:        TmdbImages;
}

// ─── People ───────────────────────────────────────────────────────────────────

export interface TmdbPersonDetails {
  id:                    number;
  adult?:                boolean;
  name:                  string;
  original_name?:        string | null;
  biography?:            string | null;
  known_for_department?: string | null;
  gender?:               number | null;
  birthday?:             string | null;
  deathday?:             string | null;
  place_of_birth?:       string | null;
  profile_path?:         string | null;
  homepage?:             string | null;
  popularity?:           number | null;
  also_known_as?:        string[];
  external_ids?:         { imdb_id?: string | null };
}

// An entry of `combined_credits`: a title, and what the person did in it.
// `adult` is the mark of the title.
export interface TmdbPersonCredit {
  id:              number;
  adult?:          boolean;
  media_type:      string;
  credit_id?:      string;
  title?:          string | null;
  name?:           string | null;
  original_title?: string | null;
  original_name?:  string | null;
  character?:      string | null;
  job?:            string | null;
  department?:     string | null;
  release_date?:   string | null;
  first_air_date?: string | null;
  poster_path?:    string | null;
  popularity?:     number | null;
  vote_average?:   number | null;
  vote_count?:     number | null;
  episode_count?:  number | null;
}

// `id` is the person's.
export interface TmdbPersonCombinedCredits {
  id?:   number;
  cast?: TmdbPersonCredit[];
  crew?: TmdbPersonCredit[];
}
