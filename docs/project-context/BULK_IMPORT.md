# Bulk Import (Folder)

> **Not offered in the interface yet.** The `/transfer` page that hosts
> this flow has no nav item or link, and `proxy.ts` redirects `/transfer`
> → `/nest`. See ROUTING.md for the redirect entry.

```
Source of truth: lib/bulk-import-parser.ts · app/api/movies/bulk-import/* ·
                 components/bulk-import-dialog.tsx · components/bulk-import/* ·
                 components/transfer-explorer.tsx
```

> The "Import from folder" flow on `/transfer`. User picks a directory on
> their disk; client parses filenames; server matches against TMDB;
> matched items land in the user's Nest or Wishlist.
>
> Files never leave the device — only parsed titles, years, and
> (after preview) resolved tmdbIds are sent to the server. Folder import
> is movie-only: every `ImportItem` has `mediaType: 'movie'` (literal
> type pin in the parser), and the wire format omits the field.

---

## Where the feature lives

| Concern | File |
|---|---|
| Page wrapper | `app/(app)/transfer/page.tsx` (server component, auth via `app/(app)/layout.tsx`) |
| Top-level UI | `components/transfer-explorer.tsx` (Import / Export toggle, folder/CSV/JSON sub-tabs) |
| Folder-import dialog | `components/bulk-import-dialog.tsx` (`BulkImportFlow` + `BulkImportDialog` wrapper) |
| Its three steps | `components/bulk-import/step1-pick.tsx`, `step2-review.tsx` + `step2-row.tsx`, `step3-progress.tsx`; shared types and limits in `bulk-import-types.ts` |
| Parser (pure, no I/O) | `lib/bulk-import-parser.ts` |
| Preview endpoint (read-only dry-run) | `app/api/movies/bulk-import/preview/route.ts` |
| Import endpoint (writes) | `app/api/movies/bulk-import/route.ts` |
| TMDB type-specific search helpers | `lib/tmdb.ts → searchMovieByTitle` / `searchTvByTitle` |
| Tests | `__tests__/unit/bulk-import-parser.test.ts` (parser, 64 tests) · `__tests__/integration/bulk-import.test.ts` (import endpoint) · `__tests__/integration/bulk-import-preview.test.ts` (preview endpoint) |

---

## User flow

Three steps inside one modal-style flow (`BulkImportFlow`). Same flow runs
inline on `/transfer → Import → From Folder`.

### Step 1 — Pick folder

- Three card-based path indicators ("Pick folder → Verify items → Import")
  spell out the journey. All three are styled with the accent palette so
  the user sees the full happy-path before committing.
- Centered "Choose folder…" button triggers a hidden
  `<input type="file" webkitdirectory>` element. The browser shows its
  native confirm prompt ("Upload N files to this site?") — there is no
  way to suppress it; this is a Web-platform privacy gate.
- Above the button: "File naming requirements" block — typography-driven
  (no card chrome), two columns:
  - **Left column** stacks two patterns:
    - **Blu-ray / DVD folders**: `Title (Year)/BDMV/…` and
      `Title (Year)/VIDEO_TS/…` — 4-digit year required on the parent folder.
    - **Movies**: `Title (Year).ext` — 4-digit year required.
  - **Right column**:
    - **Works with**: three concrete examples — `The Dark Knight (2008).mkv`,
      `Interstellar (2014)/BDMV/…` (Blu-ray disc), `Avengers (2010)/VIDEO_TS/…`
      (DVD disc).
    - **Off-pattern names**: short note that off-pattern files may still
      import but matching is best-effort; recommends renaming to
      `Title (Year).ext` for consistent results. The paragraph is
      width-capped (`max-w-[22rem]`) so it doesn't stretch the column.
- Below the columns: orange TV-series carve-out — "TV series are not
  supported by folder import. Add series manually through Search."
  Folder import is movie-only end-to-end.
- Inline note: "Up to 500 entries per import. One movie = 1 entry.
  Folder size doesn't matter, only the preview list is capped."

**Empty / canceled pick handling.** The picker fires no `change` event
when the user picks an empty folder (Chrome / Edge silently drop the
selection) or cancels with Esc / Cancel button. To keep the user from
being stranded staring at silence, `Step1Pick` listens for the native
`cancel` event on the input and toasts "No importable movie files found"
with the description "No folder was selected, or the folder is empty.
Pick a folder containing video files." A `pickerPendingRef` flag is set
on button click and cleared on either `change` or `cancel`, so the toast
can't fire from unrelated sources. Side-effect: an explicit user cancel
also produces this toast — accepted compromise since browsers don't
expose a way to distinguish.

### Step 2 — Verify items

After the folder is picked, the browser hands `BulkImportFlow.handleFiles`
a `FileList`. The flow:

1. If `rawFiles.length === 0` (browser fired `change` with empty list —
   Firefox shape) → toast "No importable movie files found / The selected
   folder appears to be empty or contains no files the browser can read."
   and stay on Step 1.
2. Maps each `File` to `{ relativePath: file.webkitRelativePath || file.name }`.
3. Calls `analyzeDirectory(entries)` from the parser → `{ items, skipped }`.
4. If `items.length === 0` (parser found no movie candidates — only
   non-video / hidden files, or only `series-episode` rejects) → toast
   "No importable movie files found / Choose video files named like
   Title (Year), or Blu-ray/DVD folders that contain BDMV or VIDEO_TS
   files." and stay on Step 1.
5. Otherwise transitions to Step 2 with the parsed items + skipped report.
6. Triggers `runPreview(items)` in the background — the read-only dry-run.

**Preview-loading state.** Until the dry-run completes, Step 2 hides the
table and shows a centered progress block (`<PreviewProgress>`):
"Scanning your library — N / Total files, X%". Action buttons are
disabled. Reasons:
- UX: half-badged / half-not table is confusing.
- Perf: every preview event triggers a `setItems` (auto-uncheck for
  already-in rows). With 200+ rows React would re-render the whole table
  on each event. Hiding the table while preview streams keeps the UI
  snappy regardless of folder size.

**Loaded state.** Table appears with one row per parsed item. Columns
(left → right):
- Checkbox — selected by default for high+medium confidence; unchecked
  for low; **locked** for already-in-library rows (preview marked them).
- Title — inline-editable input.
- Year — inline-editable number input.
- Destination — Nest/Wishlist Select. Replaced by `<LibraryBadge>` for
  already-in rows (we never move existing rows on bulk-import; conflict
  policy enforces). No "Type" column — folder import is movie-only.
- Match — outcome pill: High (exact-year hit), Medium (±1 year), Low
  (weak title match), Ambiguous (multiple candidates), No match.
- Match details — secondary explanation when the match isn't clean:
  "(year mismatch)", "(title mismatch)", "Matched from TV catalog: <name>"
  for `tv fallback` rows, "Multiple matches — select one" for ambiguous,
  or em-dash for clean exact matches.
- (rightmost) Reset (↺, only when user edited a field) + Trash 🗑 actions.

**"Edited" indicator.** When the user changes title/year/type from the
parser-default, the field gets an amber ring. The Reset button restores
all three to the parsed values; selection + destination are preserved
(those are user-intent fields, not parsed values).

**Skipped report.** Below the table, collapsible: "N files were not added
to the import list" with per-reason counts. The full SkipReason union is
defined in `lib/bulk-import-parser.ts`:
- `not-video` — subtitles, NFOs, posters, etc.
- `hidden` — `.DS_Store`, `Thumbs.db`, `desktop.ini`, dotfiles.
- `series-episode` — file name carries an episode marker (S01E01, 1x01,
  "Season N Episode N"). Folder import is movie-only — TV episodes are
  rejected up-front, even when the filename also has a clean title + year.
- `no-year` — movie filename or disc-root folder where the parser found
  no 4-digit year.

**Action bar (bottom).** "← Pick a different folder" · "Cancel" · "Import N items".
Import disabled while preview-loading or selection is empty.

### Step 3 — Import

On Import click:
1. The flow aborts the preview (frees TMDB calls) and POSTs to
   `/api/movies/bulk-import` with the selected items.
2. For each item, the resolved `tmdbId` from preview is forwarded so the
   server skips its own TMDB search. Items the user re-checked after
   preview marked them already-in-library still go through (server treats
   them as `already-in-library` no-op; idempotent).
3. SSE stream returns one event per item:
   `{ index, status: 'added' | 'already-in-library' | 'no-match' | 'failed',
   tmdbId?, matchedTitle?, matchedYear?, error? }`.
4. UI shows a progress bar (`done / total`, %) plus a live log of each
   row's outcome. The log uses `[scrollbar-gutter:stable]` so new entries
   don't cause horizontal layout jumps when overflow first appears.
5. Final `event: done` carries the summary `{ added, alreadyInLibrary, noMatch, failed }`.
   Summary cells (4 columns: Added / Already in library / No match / Failed)
   appear at the bottom in matching colours.
6. "Done" button → `router.refresh()` so `/nest` and `/wishlist` see the
   newly added items.

**Cancellation.** Clicking Cancel mid-import shows a `confirm()`:
"Import is still running. Cancel? Already-imported items stay in your
library." Aborts the SSE fetch via `AbortController`. Already-written
`UserMedia` rows stay (idempotent on retry).

---

## Parser — `lib/bulk-import-parser.ts`

Pure functions, no I/O. Two main entry points:

- `parseFilename(name)` → `{ title, year, confidence }` for one filename
  or folder name.
- `analyzeDirectory(entries)` → `{ items: ImportItem[], skipped: SkippedFile[] }`
  for a full directory walk.

### Supported video extensions

Whitelist (case-insensitive) — anything else gets `not-video` skip:

```
.mkv  .mp4  .avi  .mov  .m4v  .wmv  .ts  .webm  .mpg  .mpeg  .flv
```

Disc-backup container files (`.m2ts`, `.vob`, `.ifo`, `.bup`, `.clpi`,
`.mpls`, `.bdmv`) are NOT in the whitelist but are silently swallowed
when found inside a `BDMV`/`VIDEO_TS` parent — they don't pollute the
skipped report. See "Disc backups" below.

### Supported filename patterns — movies

All five separator variants between Title and Year are recognised. The
year can sit in `( )` or `[ ]` or just follow the title with any of
`space`, `.`, `_`, `-` between them.

| Pattern | Example | Result |
|---|---|---|
| `Title (Year).ext` | `The Dark Knight (2008).mkv` | `{title: "The Dark Knight", year: 2008}` |
| `Title [Year].ext` | `Pulp Fiction [1994].mp4` | `{title: "Pulp Fiction", year: 1994}` |
| `Title.Year.ext` | `Memento.2000.avi` | `{title: "Memento", year: 2000}` |
| `Title_Year.ext` | `memento_2000.mp4` | `{title: "Memento", year: 2000}` |
| `Title-Year.ext` | `the-matrix-1999.mkv` | `{title: "The Matrix", year: 1999}` |
| `Title Year.ext` | `Inception 2010.mp4` | `{title: "Inception", year: 2010}` |
| Mixed separators + tech tags | `Inception.2010.1080p.BluRay.x265.mkv` | `{title: "Inception", year: 2010, confidence: high}` (tags stripped) |
| Generic filename in named folder | `The Dark Knight (2008)/movie.mkv` | `{title: "The Dark Knight", year: 2008}` (folder fallback for stems `movie`/`film`/`video`/`main`/`index`; confidence demoted high → medium) |

### Episode-marker rejection (movie-only contract)

Folder import is **movie-only** — every emitted `ImportItem` has
`mediaType: 'movie'` (the literal type pin in `lib/bulk-import-parser.ts`).
The parser does not detect episodes, walk season folders, or consolidate
box sets. Files whose names carry an episode marker are rejected up
front via `isEpisodeLikeFilename(name)` and routed to the
`'series-episode'` skipped bucket — even when the filename also has a
clean title + year (`Show.2022.S01E01.WEB-DL.mkv`).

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

### Supported filename patterns — disc backups

| Pattern | Example | Result |
|---|---|---|
| Blu-ray, single year | `The Dark Knight (2008)/BDMV/STREAM/00000.m2ts` (+ siblings) | 1 movie row |
| Blu-ray, year range | `Some Title 2008-2013/BDMV/STREAM/00000.m2ts` | 1 **movie** row at the earliest year (multi-year rule, medium confidence) |
| DVD | `Inception (2010)/VIDEO_TS/VTS_01_1.VOB` (+ `.IFO`, `.BUP`) | 1 movie row |
| Multi-disc box set | `Box (2008)/Disc 1/BDMV/...` + `Disc 2/BDMV/...` | _per-disc_ — each `Disc N/BDMV` produces its own row, OR `'no-year'` skip if the disc folder lacks a year. Box-set parent rollup was removed with the movie-only contract. |
| Disc at picker root | `Movie (2010)/BDMV/STREAM/...` (user picked the movie folder) | 1 movie row |
| Disc with no year in folder name | `Some Folder/BDMV/...` | _skipped_ with reason `no-year` |
| Mixed extras (CERTIFICATE/, AACS/, AUX_DATA/) | sibling folders of `BDMV` | silently dropped (sibling-of-marker) |

### Tech tags stripped before year extraction

```
Quality:    1080p, 2160p, 720p, 480p, 4k, uhd
Source:     bluray, brrip, bdrip, webrip, web-dlrip, web-dl, dlrip,
            hdrip, dvdrip, hdtv, pdtv, dvdscr
Codec:      x264, x265, h264, h265, hevc, avc
Audio:      aac, ac3, dts, dts-hd, truehd, mp3, flac
Edition:    repack, proper, extended, remastered, unrated, directors-cut, final
Color:      10bit, 8bit, hdr, hdr10, sdr, dv, imax
Streamer:   amzn, nf, hulu, dsnp, atvp
Group:      rarbg, yify, yts.<tld>, ettv, evo, galaxy
AI/upscale: upscale, ai-upscale
```

Stripped twice — once before separator normalisation (catches multi-char
tokens like `WEB-DL` while `-` is still a separator), once after
(catches tags revealed by bracket removal).

### Multi-year handling

Two or more 4-digit numbers in the valid year range:

| Shape | Example | Result |
|---|---|---|
| Two trailing years (no middle) | `the_primal_vision_1990_2001`, `Show 1985-1991` | Earlier wins as release year (`1990`, `1985`); both stripped from title; **medium** confidence |
| Three+ trailing years | `thing 1990 1995 2000.mp4` | Earliest wins (`1990`); medium confidence |
| Middle in-range year + trailing release year | `Some Doc 1985 (2010).mp4` | Picks the earlier (`1985`) per the multi-trailing rule; medium confidence |
| Out-of-range year stays in title | `Blade.Runner.2049.2017.mkv` | `2049` is past `currentYear+1` so it's ignored; `2017` is the year; title becomes `Blade Runner 2049`; **high** confidence |

### Confidence bands

| Band | Default checked | Meaning |
|---|---|---|
| `high` | yes | Single trailing year, no garbage tail. Parser is sure. |
| `medium` | yes | Multi-year, garbage tail, or year-range disc folder. Worth a glance. |
| `low` | no | No year detected. Movie filenames without a year land in the `'no-year'` skipped bucket (not in `items`); the `low` band is reserved for the rare path where parsing succeeds with year=null. |

### Year requirement (rationale)

Movie candidates require a 4-digit year. Without one, same-name remakes
silently match the wrong version (e.g. "The Thing 1982" vs "The Thing
2011"). Locking the year at the input layer makes mismatches
user-detectable up front, before TMDB is even called.

Year range: `[1888, currentYear + 1]`. Lower bound is the earliest film
ever (Roundhay Garden Scene). Upper bound is computed at call time
(`getYearMax()` is a function, not a const, so long-running self-hosted
deployments stay honest as the calendar rolls forward).

### Dedup

After all classification, items are dedup'd by
`(mediaType, normalizedTitle, year)`. `Inception (2010).mkv` plus
`Inception (2010)/BDMV/...` (`.mkv` remux + the original Blu-ray
backup of the same film) collapses to one row. The highest-confidence
row wins.

---

## Preview pass — `POST /api/movies/bulk-import/preview`

Read-only dry-run. Auth + same-origin + rate-limit (limit `bulk-import-preview`,
3/60s — separate from import so a preview doesn't lock out the actual
import). Body: `{ items: [{ title, year }] }`. Movie-only flow:
`mediaType` is no longer part of the request shape — server hardcodes
`'movie'` everywhere it's read; any stray `mediaType` field on the wire
is ignored.

Per-item flow (concurrency 5):

1. **DB-first lookup** — `findMovieByTitleYear(title, year)` against
   `MediaItem` (`mediaType='movie'` AND year ∈ `{y-1, y, y+1}` OR
   `releaseDate` startsWith one of those). In-memory exact-title match
   via `areMovieTitlesEquivalent` (canonical normalize: lowercase + NFD
   diacritics strip + leading article strip + non-letter/digit/space →
   space + collapse). Year-distance scoring with ±1 tolerance. Two or
   more equally-ranked candidates → `status: 'ambiguous'` with up to
   5 candidates for the user to pick. On match, skip TMDB entirely.

2. **TMDB cache lookup** — `getMovieSearchCache(title, year)` reads the
   `TmdbSearchCache` row keyed by `movie:{normalizedTitle}:{year}`. Hits
   short-circuit further TMDB calls. TTLs: matched 90d, ambiguous 30d,
   title-mismatch 30d, **tv-fallback 30d**, no-match 14d.

3. **TMDB Pass 1 — year-filtered.** `searchMovieByTitle(title, year)`
   with `primary_release_year=year`. Lenient quality threshold:
   `vote_count >= 1` and `popularity >= 0.5`. Splits hits into
   exact-title (via `areMovieTitlesEquivalent`) and loose. **Exact-title
   wins outright over popularity** — fixed the case where "Pinocchio
   (2022)" silently picked the more-popular del Toro version over the
   exact-title Disney remake. 2+ exact candidates with similar popularity
   (runner-up ≥ 50% of leader) → `'ambiguous'`. No exact hits → loose
   leader wins with `matchConfidence: 'low'` + `matchReason: 'title mismatch'`.

4. **TMDB Pass 2 — no-year fallback with ±1 post-filter.** Runs only
   when Pass 1 returned zero hits passing the threshold.
   `searchMovieByTitle(title)` (no year), strict threshold
   (`vote_count >= 10`, `popularity >= 1`), then `release_date` year ∈
   `{y-1, y, y+1}` post-filter. Same exact-vs-loose split as Pass 1.

5. **TMDB Pass 3 — TV fallback.** Runs only when Pass 1 + Pass 2
   produced zero usable hits. `searchTvByTitle(title, year)` with strict
   gate: candidate's `name` must canonical-equivalence match the query
   AND `first_air_date` year ∈ `{y-1, y, y+1}`. Sorted by year-distance
   then popularity, top result wins with `matchConfidence: 'medium'` +
   `matchReason: 'tv fallback'`. The `id` is a TMDB **TV** id; the dialog
   surfaces "Matched from TV catalog: <name>" so the user understands
   the match came from a different catalog. Bulk-import is movie-only
   end-to-end — actual ingest of a TV-fallback row will fail at
   `getOrCreateMediaItem(tvId, 'movie')`; the preview tag prevents the
   user from being stranded on an opaque "no-match".

6. **Library status** — when a row resolves to `'matched'` (DB or any
   TMDB pass), read `MediaItem` (no-create); if present, read `UserMedia`
   for the user → `alreadyIn: 'nest' | 'wishlist' | null`.

Response: SSE stream per item:
```
{
  index, status: 'matched' | 'no-match' | 'failed' | 'ambiguous',
  tmdbId?, matchedTitle?, matchedYear?,
  matchConfidence?: 'high' | 'medium' | 'low',
  matchReason?: 'year mismatch' | 'title mismatch' | 'ambiguous' | 'tv fallback',
  alreadyIn?: 'nest' | 'wishlist' | null,
  candidates?: [{ tmdbId, title, year }]   // only when status='ambiguous'
}
```
plus final `event: done` with bucketed summary
`{ matched, alreadyInNest, alreadyInWishlist, noMatch, ambiguous, failed }`.

The dialog uses `alreadyIn` to (a) lock the row's editable fields,
(b) replace the destination Select with `<LibraryBadge>`,
(c) auto-uncheck the row, (d) cache the resolved `tmdbId` for the import
pass.

---

## Import pass — `POST /api/movies/bulk-import`

Same gating: auth, same-origin, rate-limit (limit `bulk-import`, 1/60s).
Both endpoints answer 503 instead of 429 when the limit could not be
checked - nothing is imported or looked up then
(`AUTH_AND_SECURITY.md → Rate limiting`).
Body: `{ items: [{ title, year?, destination, tmdbId?, matchedTitle?, matchedYear? }] }`.
Movie-only: server hardcodes `mediaType: 'movie'` everywhere it's read;
any stray `mediaType` on the wire is ignored.

**Validation:**
- `title` non-empty string.
- `destination` ∈ `{ 'nest', 'wishlist' }`.
- `year` required (4 digits, in `[1888, 2100]`) — UNLESS `tmdbId` is
  supplied (preview already resolved the exact title).
- `tmdbId` if present must be a positive integer.
- `matchedTitle` (optional) — informational, displayed in the per-row
  progress log. Non-empty string when present.
- `matchedYear` (optional) — informational. 4-digit integer when present.
- `items.length` ≤ 500. Soft warning at 100, hard error at 501.

Per-item flow (concurrency 5):
1. **Resolve tmdbId** in priority order:
   a. Pre-resolved `item.tmdbId` from preview — used as-is.
   b. DB-first: `findMovieByTitleYear(title, year)` against the local
      catalog (±1 year tolerance); on hit, skip TMDB entirely.
   c. TMDB fallback: `findTmdbMovieMatch(title, year)` — same helper
      preview uses, including Pass 1 / Pass 2 / Pass 3 (TV fallback)
      and the cache layer. Preview / import never disagree about which
      tmdbId a row resolves to.
2. **Catalog row** — `getOrCreateMediaItem(tmdbId, 'movie')`. Re-uses the
   canonical helper from `lib/media-item-service.ts` so ingestion stays
   single-path with manual adds. **TV-fallback caveat:** when the
   resolved `tmdbId` is a TMDB TV id (because Pass 3 fired in preview),
   this helper fetches `/movie/{tvId}` and TMDB returns 404. The error
   surfaces as per-row `'failed'` with friendly copy — the preview
   "Matched from TV catalog" hint warns the user before they hit Import.
3. **Existing UserMedia?** — `prisma.userMedia.findUnique({userId, mediaItemId})`.
   If present → `status: 'already-in-library'`. **No move.** Conflict
   policy: bulk-import never overrides a manual placement, regardless of
   the requested destination.
4. **Insert** — `prisma.userMedia.create({ inWatchList: true, inWishList: dest === 'wishlist' })`.
   On `P2002` race (two items in the same chunk resolved to the same
   tmdbId) → reclassify as `already-in-library`.

**SSE response.** Same shape as preview but per-item statuses are
`'added' | 'already-in-library' | 'no-match' | 'failed'`. Final `done`
event carries `{ added, alreadyInLibrary, noMatch, failed }`.

**Sanitised errors.** Raw exceptions (Prisma `Unique constraint failed
on the fields: ...`, TMDB stack traces) never reach the
client. `friendlyErrorMessage(err)` maps them:
- `Prisma.PrismaClientKnownRequestError` → "Database error while saving the row."
- `TMDb request failed: ...` → "TMDB lookup failed."
- Network errors → "Network error reaching TMDB."
- Anything else → "Unexpected error during import."

The full error is logged server-side via `console.error`.

**Cleanup on disconnect.** SSE `cancel()` sets a flag that stops further
`send()` calls. In-flight per-item Promises run to completion (we can't
cancel them), but their writes become no-ops. Already-written
`UserMedia` rows stay — bulk-import is idempotent so a retry doesn't
duplicate.

---

## TMDB matching policy

**Quality thresholds:**
- Pass 1 (year-filtered) — lenient: `vote_count >= 1`, `popularity >= 0.5`.
  The year filter does most of the disambiguation; the threshold filters
  obvious noise (1-star vanity uploads, mis-categorised entries) without
  rejecting legitimate niche titles like documentaries or foreign-language
  films. Earlier strict thresholds (`vote_count >= 10`) were rejecting
  real matches like "The Real Peaky Blinders" (BBC documentary).
- Pass 2 (no-year fallback) — strict: `vote_count >= 10`, `popularity >= 1`.
  Without the year filter, the strict threshold prevents accidental
  matches against low-quality same-name entries.
- Pass 3 (TV fallback) — same lenient pair as Pass 1
  (`vote_count >= 1`, `popularity >= 0.5`); the title-equivalence gate
  + ±1 year filter does the disambiguation.

**Three-pass cascade** (`findTmdbMovieMatch` in `lib/media-item-service.ts`):
- **Pass 1** — `searchMovieByTitle(title, year)` with
  `primary_release_year`. Hits split exact-title vs loose; exact-title
  wins outright over popularity. 2+ exact candidates with similar
  popularity (runner-up ≥ 50% of leader, controlled by
  `AMBIGUITY_POPULARITY_RATIO`) → `'ambiguous'`. No exact hits → loose
  leader with `matchConfidence: 'low'` + `matchReason: 'title mismatch'`.
- **Pass 2** — only when Pass 1 returned zero hits passing the threshold.
  `searchMovieByTitle(title)` (no year), strict threshold, then ±1 year
  post-filter on `release_date`. Same exact-vs-loose split.
- **Pass 3 (TV fallback)** — only when Pass 1 + Pass 2 both produced
  zero usable hits. `searchTvByTitle(title, year)` with strict gates:
  `areMovieTitlesEquivalent(title, hit.name)` AND ±1 year on
  `first_air_date`. Top survivor wins with `matchConfidence: 'medium'`
  + `matchReason: 'tv fallback'`. Movie-first contract: TV search is
  never called when any movie pass produces a hit.

**Title equivalence — `areMovieTitlesEquivalent(a, b)`** (exported from
`lib/media-item-service.ts`). Returns true iff both inputs collapse to
the same `normalizeTitleForMatch` value. Used as the single source of
truth for "do these two titles refer to the same thing?" decisions
across DB-first filter, Pass 1 / Pass 2 / Pass 3 exact-title gates.
Equivalent: `Langoliers` ↔ `The Langoliers`, `Hitler the Rise of Evil`
↔ `Hitler: The Rise of Evil`, `Matrix` ↔ `The Matrix`. Not equivalent:
`Alien` ↔ `Aliens`, `Iron Man` ↔ `Iron Man 2`, `Breaking Bad` ↔
`El Camino: A Breaking Bad Movie`.

**Best-of selection within a pass.** Within the exact-title bucket,
sort by year-distance ascending (typically 0), then popularity desc as
tiebreak. Within the loose-prefix bucket, popularity desc only.

## TMDB search cache — `TmdbSearchCache`

Memoizes `findTmdbMovieMatch` outcomes by `movie:{normalizedTitle}:{year}`.
DB-first `MediaItem` lookup runs FIRST and is unrelated to this cache —
the cache only saves redundant TMDB search calls when the catalog has no
row for the title.

| status | Set when | TTL |
|---|---|---|
| `matched` | Pass 1 / Pass 2 produced a usable movie match | 90 days; 30 days when the match is flagged as a title mismatch |
| `matched-tv` | Pass 3 (TV fallback) resolved | 30 days |
| `ambiguous` | 2+ tied candidates (any pass) | 30 days |
| `no-match` | All three passes produced nothing | 14 days |

Schema is `String` columns (no enum migration required to add new status
values). On read, the `status` is consulted only to detect `'no-match'`
(which serializes as helper return value `null`); for other statuses,
the helper trusts `resultJson` and the `matchReason` field carries the
type signal (`'tv fallback'`).

Inspect or invalidate a single row via
`scripts/maintenance/inspect-tmdb-search-cache.ts`:
```
npx tsx scripts/maintenance/inspect-tmdb-search-cache.ts --title "Inception" --year 2010
npx tsx scripts/maintenance/inspect-tmdb-search-cache.ts --title "Inception" --year 2010 --delete
```

---

## Hard limits

| Limit | Value | Where |
|---|---|---|
| Items per import | 500 | `MAX_ITEMS` in both endpoints + client-side check |
| Concurrency (TMDB) | 5 | `CONCURRENCY` in both endpoints |
| Soft warning threshold | 100 | `SOFT_WARNING_THRESHOLD` in dialog |
| Rate-limit (import) | 1 / 60s / user | limit `bulk-import`, counted per user id |
| Rate-limit (preview) | 3 / 60s / user | limit `bulk-import-preview`, counted per user id (deliberately separate so preview doesn't burn import budget) |

---

## Conflict policy (already-in-library)

When a user re-imports a title that's already in their library, the
endpoint returns `status: 'already-in-library'` and **does not move it**
between Nest and Wishlist regardless of the requested destination.

Why: bulk-import is meant to add new things, not silently undo a manual
placement decision the user made earlier. The dialog reinforces this by
locking the row's editable fields and auto-unchecking it during preview
— if the user really wants to change placement, they do it manually on
`/nest` or `/wishlist`.

---

## What's not supported (yet)

- **CSV / JSON import** — Transfer page has the tabs but they render a
  "coming soon" placeholder.
- **Export** — same — tabs in place, behaviour TBD.
- **`m2ts` / `vob` files outside disc-backup structures** — would need
  a per-file extension whitelist expansion. Currently only the
  `BDMV/VIDEO_TS` folder pattern is recognised.
- **Bare-numbered episodes** (`E01.mkv`, `01.mkv`) — episode pattern
  requires both `S` and `E` markers. Without them, files are treated
  as movies.
- **Box-sets without disc structure** (e.g., a folder with raw
  `Show 2008/Season 1/Episode 01.mkv` files where filenames lack
  `S01E01` markers) — parser sees individual movies because there's no
  episode signal in filenames.

---

## Tests

Each rule has one owner:

- `__tests__/unit/bulk-import-parser.test.ts` - a file name to a title
  and a year: year extraction, several years, episode markers, disc
  backups, dedup, files without a year, generic file names.
- `__tests__/unit/title-equivalence.test.ts` - `areMovieTitlesEquivalent`:
  articles, colons, diacritics, case; substrings, sequels and longer
  titles do not match.
- `__tests__/unit/bulk-import-matcher.test.ts` - the matching itself,
  called directly: `findTmdbMovieMatch` (Pass 1, Pass 2, the TV
  fallback and its gates, the floors, the exact-title preference, the
  title-mismatch flag, ambiguity, the search cache with its statuses
  and lifetimes, a failure of TMDb) and `findMovieByTitleYear` (what
  it decides on top of the rows the database returns). Only the TMDb
  search and the database are replaced.
- `__tests__/integration/bulk-import-preview.test.ts` - the preview
  route: gating, the read-only contract, `alreadyIn`, and how each kind
  of match is turned into a row of the stream.
- `__tests__/integration/bulk-import.test.ts` - the import route:
  gating (401 / 403 / 429), validation, added / already in library /
  no match / failed, never moving a title between Nest and Planned, an
  ambiguous match never guessed, the pre-resolved `tmdbId`, sanitised
  error messages.

(Originally the matching rules were tested only through the two routes,
most of them twice; the matchers got their own test file on 2026-12-18
and the route files kept what belongs to a route.)

Run all of the fast group: `npm test`. Targeted suites:
```
npx vitest run __tests__/unit/bulk-import-parser.test.ts
npx vitest run __tests__/unit/title-equivalence.test.ts
npx vitest run __tests__/unit/bulk-import-matcher.test.ts
npx vitest run __tests__/integration/bulk-import-preview.test.ts
npx vitest run __tests__/integration/bulk-import.test.ts
```
