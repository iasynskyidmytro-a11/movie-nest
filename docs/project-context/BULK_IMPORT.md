# Bulk import (folder)

> The specification of "Import from folder": the user picks a directory
> on their disk, the browser parses the file names, the server matches
> them against TMDb, and the matched movies land in the user's Nest or
> Planned list (`wishlist` in code).
>
> **Source of truth:** `lib/bulk-import-parser.ts` (names),
> `lib/media-item-service.ts` (`findMovieByTitleYear`,
> `findTmdbMovieMatch`), `app/api/movies/bulk-import/*` (the two
> routes), `components/bulk-import-dialog.tsx` and
> `components/bulk-import/*` (the dialog).

Three rules hold everywhere below:

- **Files never leave the device.** Only parsed titles, years and, after
  the preview, resolved TMDb ids are sent to the server.
- **Movie-only.** Every item is a movie: the parser pins
  `mediaType: 'movie'`, the wire format omits the field, and the server
  ignores a stray `mediaType`. TV episodes are rejected up front.
- **A year is required.** See "Year requirement (rationale)".

**Not offered in the interface yet.** The flow lives on `/transfer`,
which has no nav item or link, and `proxy.ts` redirects `/transfer` to
`/nest`. The redirect covers the page only, so the two API routes are
closed by themselves: `FOLDER_IMPORT_OPEN` (`lib/folder-import.ts`) is
`false`, and both answer `404` `{ "error": "Not found" }` to every
request that reaches them. That comes before everything else, the
session check included, because that check records the activity of the
session and a closed route writes nothing. The rest of this document
describes the import as it works when it is open; what opening it takes
is said in `lib/folder-import.ts`.

---

## User flow

Three steps in one flow (`BulkImportFlow`, "the dialog" below),
rendered inline on `/transfer` under Import, From Folder.

### Step 1 - Pick folder

- The step shows the naming requirements - `Title (Year).ext` for a
  movie file, `Title (Year)/BDMV/...` or `Title (Year)/VIDEO_TS/...`
  for a disc backup, a 4-digit year in both - and says that off-pattern
  names may still import with less reliable matching, that TV series
  are not supported ("Add series manually through Search"), and that an
  import takes up to 500 entries, one movie being one entry.
- "Choose folder" opens the browser's directory picker. The browser's
  own prompt ("Upload N files to this site?") cannot be suppressed - it
  is a privacy gate of the web platform.
- **Nothing picked.** An empty folder and a cancelled picker look the
  same to the page, so both get the toast "No importable movie files
  found" - an explicit cancel too; that is the accepted compromise. A
  folder without a single movie candidate gets the same toast with the
  naming hint. The flow stays on step 1.

### Step 2 - Verify items

The names are parsed in the browser, then the preview - a read-only dry
run - asks the server what each row matches.

- **While the preview runs** the table is hidden behind a progress
  block and the actions are disabled: a half-badged table is confusing,
  and every preview event would re-render the whole table.
- **A row** has a checkbox, an editable title and year, a destination
  (Nest by default, or Planned), the match pill - High (exact year),
  Medium (±1 year), Low (weak title match), Ambiguous, No match - and
  the match details: "(year mismatch)", "(title mismatch)", "Matched
  from TV catalog: <name>", or "Multiple matches - select one" with the
  candidates.
- **Ticked by default:** rows the parser is sure of (high and medium).
  The preview unticks rows already in the library and rows without a
  match; the user can tick a row without a match back.
- **A row already in the library is locked**: its checkbox and its
  fields are disabled, and a badge stands instead of the destination
  ("Conflict policy").
- **An ambiguous row is not imported until the user picks a
  candidate**, and does not count as selected before that.
- **Edited fields** get an amber ring; Reset restores the parsed title
  and year and keeps the tick and the destination. A row can be removed.
- **Batch actions:** select all, deselect all, all to Nest, all to
  Planned, and a filter by the match outcome.
- **Skipped report**, collapsible: "N files were not added to the
  import list", counted per reason ("Which files become candidates").
- **Import is disabled** while the preview runs, when nothing valid is
  ticked (an empty title, a year outside 1888..2100) and above 500
  ticked rows; from 100 on, a note estimates how long the import takes.

Two things the code does that follow from the order of the steps:

- The preview runs once, on the parsed names. Editing a title or a year
  afterwards does not run it again: a row the preview matched is
  imported by the id the preview found, and an edit changes what is
  looked up only for a row that has no such id.
- The preview is best-effort. When its request fails, the table appears
  with the parser's confidence in place of a match, and the import
  resolves every row by itself.

### Step 3 - Import

- The dialog stops a preview that is still running and sends the ticked
  rows. A row carries the `tmdbId` the preview resolved, or the
  candidate the user picked, so the server does not search again.
- A progress bar and a live log show the outcome of every row; at the
  end four counters - Added, Already in library, No match, Failed.
  "Done" refreshes the server data, so `/nest` and `/wishlist` show
  the new titles.
- **Cancel while the import runs** asks first: "Import is still
  running. Cancel? Already-imported items stay in your library." The
  request is aborted; rows already written stay.
- A request refused before the stream starts (a validation error, a
  request limit) is shown as "Import failed" with the server's message.

---

## Parser - `lib/bulk-import-parser.ts`

Pure functions, no I/O: `parseFilename(name)` → `{ title, year,
confidence }` for one file or folder name, and
`analyzeDirectory(entries)` → `{ items, skipped }` for a whole pick.

### Which files become candidates

Each file is classified in this order; the first rule that fits wins:

1. **Inside a disc backup** (`BDMV` or `VIDEO_TS` on its path): the
   folder above the marker is ONE movie. See "Disc backups".
2. **`hidden`** - the name starts with a dot (`.DS_Store`).
3. **`not-video`** - the extension is not on the whitelist
   (case-insensitive): `.mkv .mp4 .avi .mov .m4v .wmv .ts .webm .mpg
   .mpeg .flv`. Subtitles, NFO files, posters.
4. **`series-episode`** - the name carries an episode marker.
5. **`no-year`** - no 4-digit year can be read from the FILE name. The
   parent folder is never used for a plain video file: `The Dark Knight
   (2008)/movie.mkv` is skipped, not imported as that film.
6. Otherwise the file is a movie candidate.

Reasons 2 to 5 (and a disc folder without a year) are what the skipped
report counts. The dialog's labels: "Hidden / system file", "Not a video
file", "TV episode files are not supported", "Missing year - rename to
"Title (Year).ext" to include".

### Episode-marker rejection (movie-only contract)

The parser does not detect series, walk season folders or consolidate
box sets. A file whose name carries an episode marker is rejected even
when the name also has a clean title and year
(`Show.2022.S01E01.WEB-DL.mkv`).

| Pattern detected as TV episode (rejected) | Example |
|---|---|
| `SxxExx` (separator-tolerant: `S01E01`, `S01.E01`, `S01_E01`, `S1 E1`) | `Show.S01E01.mkv` |
| `SxxExxvN` (scene re-encode `v2`/`v3` suffix) | `Show S01E01v2.mkv` |
| `NxNN` / `NxNNvN` | `Show 1x01.mkv`, `Show 2x05v2.mkv` |
| `Season X Episode Y` (also `Season X Ep Y`) | `Show Season 1 Episode 1.mkv` |

Patterns that look TV-shaped but are NOT episode markers (must stay
parseable as movies): `1920x1080` (resolution), `2049 (2017)` (sequel
year), `01. Captain America (2011)` (track-number prefix), `300.2006`
(numeric title).

### Title and year from a name

The year can sit in `( )` or `[ ]`, or just follow the title after a
space, `.`, `_` or `-`.

| Pattern | Example | Result |
|---|---|---|
| `Title (Year).ext` | `The Dark Knight (2008).mkv` | `The Dark Knight`, 2008 |
| `Title [Year].ext` | `Pulp Fiction [1994].mp4` | `Pulp Fiction`, 1994 |
| `Title.Year`, `Title_Year`, `Title-Year`, `Title Year` | `Memento.2000.avi`, `memento_2000.mp4`, `the-matrix-1999.mkv`, `Inception 2010.mp4` | `Memento`, 2000; `The Matrix`, 1999; `Inception`, 2010 |
| Mixed separators + tech tags | `Inception.2010.1080p.BluRay.x265.mkv` | `Inception`, 2010 (tags stripped) |

- **Separators** `.`, `_`, `-`, `+` become spaces. A bracketed group
  without a 4-digit number (`[RARBG]`, `(Extended)`) is dropped as a
  release tag; a bracket with a year is kept.
- **Tech tags are stripped before the year is looked for**, twice: once
  before the separators are normalised (so `WEB-DL` and `H.264` are
  still whole) and once after (tags that the bracket removal exposed).

  ```
  Quality:    2160p, 1080p, 720p, 480p, 4k, uhd
  Source:     bluray, blu-ray, brrip, bdrip, webrip, web-dl, web-dlrip,
              dlrip, hdrip, dvdrip, hdtv, pdtv, dvdscr
  Codec:      x264, x265, h264, h265, hevc, avc
  Audio:      aac, ac3, dts, dts-hd, truehd, mp3, flac
  Edition:    repack, proper, extended, remastered, unrated,
              directors.cut, final
  Color:      10bit, 8bit, hdr, hdr10, sdr, dv, imax
  Streamer:   amzn, nf, hulu, dsnp, atvp
  Group:      rarbg, yify, yts.<tld>, ettv, evo, galaxy
  AI/upscale: upscale, ai-upscale
  ```

  `max` (a streaming tag) is left out on purpose: it would cut "Mad
  Max" and "Max Payne".
- **The title is title-cased**; small words stay lowercase in the
  middle, and a word with a digit is kept as written.

### Several years in one name

Only 4-digit numbers inside the valid range count as years. A year is
"trailing" when no word follows it.

| Shape | Example | Result |
|---|---|---|
| One trailing year | `Memento 2000` | that year; **high** |
| One year, unknown words after it | `Coyote Ugly 2000 Web Dlrip 265` | the year, the text before it as the title; **medium** |
| Two or more trailing years | `the_primal_vision_1990_2001`, `Some Doc 1985 (2010)`, `thing 1990 1995 2000` | the EARLIEST is the release year (the later ones are usually a re-release, a restoration or an encoder's year); all of them leave the title; **medium** |
| A year inside the title + a trailing year | `2001 A Space Odyssey (1968)` | the trailing year (the latest, when there are several - then **medium**); the inner one stays in the title; **high** |
| A number above the range | `Blade.Runner.2049.2017.mkv` | `2049` is not a year, so it stays in the title; 2017; **high** |

Two rare shapes: several years that are all followed by words - the
latest is taken as a guess, **medium**; a single year that is the first
token, with words after it - no year at all.

### Disc backups

| Pattern | Example | Result |
|---|---|---|
| Blu-ray, single year | `The Dark Knight (2008)/BDMV/STREAM/00000.m2ts` (+ siblings) | 1 movie row |
| Blu-ray, year range | `Some Title 2008-2013/BDMV/STREAM/00000.m2ts` | 1 movie row at the earliest year (the several-years rule, medium confidence) |
| DVD | `Inception (2010)/VIDEO_TS/VTS_01_1.VOB` (+ `.IFO`, `.BUP`) | 1 movie row |
| Multi-disc box set | `Box (2008)/Disc 1/BDMV/...` + `Disc 2/BDMV/...` | per disc: each `Disc N` folder is its own row, or a `no-year` skip when its name has no year. The box-set folder above is not used |
| Disc at picker root | `Movie (2010)/BDMV/STREAM/...` (the user picked the movie folder) | 1 movie row |
| Disc with no year in folder name | `Some Folder/BDMV/...` | skipped, `no-year` |
| Extras beside the marker | `CERTIFICATE/`, `AACS/`, `AUX_DATA/` | dropped silently |

Only here is a FOLDER name the source of the title. Every file inside a
disc backup - the `.m2ts`, `.vob`, `.ifo`, `.bup`, `.clpi`, `.mpls`
files too - is swallowed without an entry in the skipped report, so one
Blu-ray does not flood it.

### Confidence bands

| Band | Default checked | Meaning |
|---|---|---|
| `high` | yes | A single trailing year, no unknown tail. The parser is sure |
| `medium` | yes | Several years, an unknown tail, or a year-range disc folder. Worth a glance |
| `low` | no | No year. Such a name does not reach the list today (it is skipped as `no-year`), so the band is a reserve |

### Year requirement (rationale)

Movie candidates require a 4-digit year. Without one, same-name remakes
silently match the wrong version ("The Thing" of 1982 and of 2011).
Fixing the year at the input makes a mismatch visible to the user
before TMDb is even asked. Stray videos without a year (screen
recordings, helper clips) would also bury the real candidates.

Year range of the parser: `[1888, currentYear + 1]`. The lower bound is
the earliest film (Roundhay Garden Scene). The upper bound is computed
at call time, so an instance that runs for years stays right; one year
ahead covers early copies of films due next year, and a wider buffer
would let numbers in titles pass as years. (The two routes accept
1888..2100 for a year typed by the user.)

### Dedup

After classification the items are deduplicated by `(title without case
and diacritics, year)`. `Inception (2010).mkv` plus
`Inception (2010)/BDMV/...` - a remux and the original disc of the same
film - collapse to one row; the higher confidence wins.

---

## TMDB matching policy

A row is resolved to a TMDb id in this order, the same for the preview
and for the import, so the two never disagree about a row:

1. **The local catalog** - `findMovieByTitleYear`. A hit costs no TMDb
   call.
2. **The search cache** - a remembered outcome of step 3
   (`TmdbSearchCache`).
3. **TMDb** - `findTmdbMovieMatch`: up to three passes, one search
   each; one on the happy path.

Years are accepted within ±1 everywhere, so a festival year against a
theatrical one, or an off-by-one in a file name, does not end in "no
match".

### Title equivalence - `areMovieTitlesEquivalent(a, b)`

The single rule for "do these two titles name the same thing": both
collapse to the same value after lowercasing, removing diacritics, a
leading article (`the`, `a`, `an`) and punctuation. An empty result
never matches.

- Equivalent: `Langoliers` ↔ `The Langoliers`, `Hitler the Rise of
  Evil` ↔ `Hitler: The Rise of Evil`, `Matrix` ↔ `The Matrix`.
- Not equivalent: `Alien` ↔ `Aliens`, `Iron Man` ↔ `Iron Man 2`,
  `Breaking Bad` ↔ `El Camino: A Breaking Bad Movie`.

### The local catalog first

Movies of the catalog whose year (the `year` column or the start of
`releaseDate`) is the asked year ±1, and whose `title` or
`originalTitle` is equivalent to the asked title. A substring match is
not reliable enough to reuse a row. The closest year wins: an exact
year is **high**, ±1 is **medium**. A candidate without a readable year
is dropped, or a same-titled remake could match. Two or more candidates
at the same distance cannot be told apart → **ambiguous**, with up to 5
candidates for the user.

A row marked as removed from TMDb is not filtered out here. The rule
for such a match is in `DATABASE.md` ("Soft-delete"): TMDb is asked,
and the mark goes only when TMDb has the title again. The code does
less today: the import route clears the mark of any title it resolves
- also of one it then answers as already in the library - without
asking.

### TMDB Pass 1 - with the year

`searchMovieByTitle(title, year)` (`primary_release_year`). Lenient
quality floor - `vote_count >= 1`, `popularity >= 0.5`: the year filter
does most of the work, and the floor only removes obvious noise without
rejecting documentaries and foreign-language films.

- **An exact title wins outright over popularity.** Otherwise
  "Pinocchio (2022)" picks the more popular del Toro film over the
  Disney remake that carries exactly that title. The result is **high**.
- Two or more exact titles with similar popularity (the runner-up has at
  least 50 % of the leader's, `AMBIGUITY_POPULARITY_RATIO`) →
  **ambiguous**. Otherwise the exact title nearest in year wins, then
  the more popular one.
- No exact title: the most popular hit is taken as **low** with the
  reason `title mismatch` - or **ambiguous** when several hits share the
  leader's title with similar popularity.

### TMDB Pass 2 - without the year

Only when Pass 1 had no hit above its floor. `searchMovieByTitle(title)`
without a year, a strict floor - `vote_count >= 10`, `popularity >= 1`,
because popularity is the only ranking signal left - and then only
results whose `release_date` year is within ±1.

- Exact titles first, by year distance, then popularity: **high** for
  the exact year, **medium** for ±1; **ambiguous** when two or more
  stand at the same distance with similar popularity.
- No exact title: a title that starts with the query, or the other way
  round ("Iron Man 2" for "Iron Man"), is taken as **low** with
  `title mismatch` - of several, the nearest in year, then the most
  popular.

### TMDB Pass 3 - TV fallback

Only when the movie passes produced nothing usable: the TV search is
never called when a movie pass has a hit. `searchTvByTitle(title, year)`
with the lenient floor of Pass 1 and two gates: the `name` is equivalent
to the query AND the `first_air_date` year is within ±1. The closest
year, then the most popular, wins as **medium** with the reason
`tv fallback`. It resolves miniseries and shows that are named like a
movie folder ("The Langoliers (1995)" exists on TMDb only as TV).

The id of such a match is a TMDb **TV** id, while the import treats
every id as a movie id. The reason for showing it at all is the hint
"Matched from TV catalog: <name>": the user sees where the match came
from instead of an opaque "No match", and can add the series through
Search.

### Search cache

Every outcome of the three passes is remembered per (normalized title,
year): a match, a TV-fallback match, an ambiguous result and "no match"
(statuses `matched`, `matched-tv`, `ambiguous`, `no-match`). The
catalog lookup runs BEFORE the cache and is unrelated to it; the cache
only saves repeated TMDb searches for titles the catalog does not have.
Key, lifetime per outcome and how one row is removed by hand:
`DATABASE.md` ("`TmdbSearchCache`").

---

## Preview pass - `POST /api/movies/bulk-import/preview`

A read-only dry run: it creates no `MediaItem` and no `UserMedia`; the
only thing it stores is an outcome in the search cache.

- **Body:** `{ items: [{ title, year }] }`, 1..500 items; `title`
  non-empty after trimming, `year` an integer 1888..2100 and required.
- **Per item:** resolve (see "TMDB matching policy"); for a match, read
  the catalog row for `(tmdbId, 'movie')` and the caller's library row →
  `alreadyIn`.
- **The answer** is an event stream, one `data:` event per item as it
  finishes - within a group of 5 not necessarily in the order of the
  request, `index` says which:

  ```
  {
    index, status: 'matched' | 'no-match' | 'ambiguous' | 'failed',
    tmdbId?, matchedTitle?, matchedYear?,
    matchConfidence?: 'high' | 'medium' | 'low',
    matchReason?: 'year mismatch' | 'title mismatch' | 'ambiguous' | 'tv fallback',
    alreadyIn?: 'nest' | 'wishlist' | null,
    candidates?: [{ tmdbId, title, year }],   // only when 'ambiguous'
    error?                                    // only when 'failed'
  }
  ```

  then `event: done` with `{ matched, alreadyInNest, alreadyInWishlist,
  noMatch, ambiguous, failed }`. `matched` counts every matched row;
  the two "already in" numbers are the part of them that is in the
  library.
- `matchReason` is `year mismatch` for a **medium** match whose year
  differs from the asked one; a reason the matcher gave (`title
  mismatch`, `tv fallback`) comes first. An ambiguous row carries
  `matchConfidence: 'low'` and `matchReason: 'ambiguous'`.

---

## Import pass - `POST /api/movies/bulk-import`

- **Body:** `{ items: [{ title, destination, year?, tmdbId?,
  matchedTitle?, matchedYear? }] }`, 1..500 items. `title` non-empty;
  `destination` is `'nest'` or `'wishlist'`; `year` an integer
  1888..2100, required UNLESS `tmdbId` (a positive integer) is given;
  `matchedTitle` (a non-empty string) is shown in the progress log;
  `matchedYear` (an integer 1888..2100) is informational. Neither
  decides identity.
- **Per item:**
  1. **Resolve the id.** A given `tmdbId` is used as it is. Without one
     the title is resolved exactly like in the preview; nothing found is
     `no-match`. An ambiguous result is `failed` with "Multiple
     possible matches - open preview to pick one." - the import never
     guesses.
  2. **The catalog row** comes from `getOrCreateMediaItem(tmdbId,
     'movie')`, the same path as a manual add.
  3. **Already in the library** → `already-in-library`; the row of the
     library is not changed. See "Conflict policy".
  4. **Otherwise the row is created** with `inWatchList: true`,
     `inWishList` by the destination and `bucketEnteredAt` now. Two
     items of one import that resolve to the same film: the first is
     `added`, the second `already-in-library`.
- **The answer** is an event stream, one `data:` event per item:
  `{ index, status: 'added' | 'already-in-library' | 'no-match' |
  'failed', tmdbId?, matchedTitle?, matchedYear?, error? }`, then
  `event: done` with `{ added, alreadyInLibrary, noMatch, failed }`.

**Sanitised errors.** A raw exception (a Prisma message with field
names, a TMDb stack trace) never reaches the client from either route.
In the import `friendlyErrorMessage` turns it into one of a few short
sentences ("Database error while saving the row. ...", "TMDB lookup
failed. ...", "TMDB did not answer in time. ...", "Network error
reaching TMDB.", "Unexpected error during import."), and the full error
is logged on the server. A failed row of the preview always says
"Could not check this title."; the log gets the class and code of the
error, and the HTTP status of a refusal by TMDb.

**When the client goes away.** No further group of 5 is started. Items
already started run to their end and what they wrote stays; nothing
more is sent. The import is idempotent, so a retry adds no duplicates.

### Both routes

While the import is open: session, same origin, then a request limit
per user, then the body. Refusals before the stream are JSON: 400 for a
malformed body (`Too many items: max 500, got N`,
`Invalid item at index N`, ...), 401, 403, 429, and 503 when the limit
could not be checked - nothing is looked up or imported then
(`API_FLOW.md`, "API error contract"; the cache headers of the stream:
"Cache headers" there).

---

## Conflict policy (already-in-library)

When a user imports a title that is already in their library, the
import answers `already-in-library` and **does not move it** between
Nest and Planned, whatever destination was asked.

Why: a bulk import is meant to add new things, not to silently undo a
placement the user made by hand. The dialog reinforces it - the preview
locks such a row and unticks it. Whoever wants to change the placement
does it on `/nest` or `/wishlist`.

---

## Hard limits

| Limit | Value | Where |
|---|---|---|
| Items per import | 500 | `MAX_ITEMS` in both routes, `HARD_CAP` in the dialog. It counts rows after the parser's dedup - the number the user sees |
| Items processed at once | 5 | `CONCURRENCY` in both routes |
| Soft warning | 100 selected | `SOFT_WARNING_THRESHOLD` in the dialog |
| Request limit, import | 1 / 60 s / user | limit `bulk-import` |
| Request limit, preview | 3 / 60 s / user | limit `bulk-import-preview` - separate on purpose, so a preview does not use up the import |
| Candidates of an ambiguous row | 5 | `AMBIGUITY_CANDIDATE_LIMIT` |

---

## What's not supported (yet)

- **The page itself** is not reachable in the interface (see the top).
- **CSV / JSON import and Export** - the Transfer page has the tabs;
  they show a "coming soon" panel.
- **TV series.** Episode files are skipped; a series is added through
  Search.
- **`.m2ts` / `.vob` files outside a disc-backup structure** - only the
  `BDMV` / `VIDEO_TS` folder pattern is recognised.
- **Bare-numbered episodes** (`E01.mkv`, `01.mkv`) - the episode pattern
  needs both markers, so such files are treated as movies (and are
  skipped when they have no year).
- **Box sets without a disc structure and without episode markers**
  (`Show 2008/Season 1/Episode 01.mkv`) - the parser sees single files
  and judges each by its own name.
