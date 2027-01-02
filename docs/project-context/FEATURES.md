# Features

> What the application is expected to do: the user's scenarios, the rules
> by which features work together, and the requirements for loading and
> caching that are not obvious. The contracts of the API are in
> `API_FLOW.md`, the meaning of the data in `DATABASE.md`, the folder
> import in `BULK_IMPORT.md`, sign-in in `docs/authentication-explained.md`.
>
> Section numbers are stable: code comments and other documents cite
> § 5a and § 12 ("Cursors").

## Pages

| Page | What it is for | What it loads |
|---|---|---|
| `/` | Landing page for visitors who are not signed in | Nothing. Where its images lie stands in a setting of the server (§ 11) |
| `/login`, `/login/link` | The one sign-in page, and the page the emailed link opens (§ 10) | Nothing. `/login` shows the posters of the landing page |
| `/nest`, `/wishlist` | The library: Nest is the personal collection, the titles a person chooses to keep - neither a history of what was watched nor a list of what is owned. The other list holds the titles to watch. The interface says **Planned**; code, routes and the database say `wishlist` | The list columns of the page's rows; the details of a title when it is opened |
| `/discover` | Search the catalogue and TMDb, add titles; "Trending this week" | The library as `{ id, inWishList }` for the badges; search and trending on demand |
| `/top-movies` | Tops of movies and series (the route name is kept for the stability of links) | One list per choice of the toggles |
| `/people` | People, their filmographies, the leaderboard | The leaderboard; a person on demand |
| `/franchises` | Every known franchise and the user's progress through it (§ 9) | All franchises in one query; the open one on demand |
| `/transfer` | Import from a folder (`BULK_IMPORT.md`). Built, but **not offered in the interface yet**: the address leads to `/nest` | - |
| `/guide` | The User Guide: what the app can do and how it is used | Nothing. Where its images lie stands in a setting of the server (§ 11) |
| `/settings`, `/settings/delete-account` | Account, active sessions, deletion (§ 10) | The account row; the session list on demand |

Every page of the signed-in part checks the session itself before it
does anything else. A page reads through the database on the server and
hands the result to a client component, which mutates through the API
and updates the screen optimistically.

## Opening a title is not adding it

Two things can happen to a TMDb title, and they must not be confused.

- **Opening** (`GET /api/media/[mediaType]/[tmdbId]`) is read-only for
  the user. It may create the shared catalog row, so that the next open
  is served from the database. It never puts the title into a library.
- **Adding** (`POST /api/movies`) creates the user's own row. It is
  idempotent: adding a title that is already there returns its state.

Opening titles enriches the shared catalog and never changes anybody's
Nest or Planned list. Adding is always a separate, explicit action.

## Adult content is not shown

Films and series that TMDb marks as adult appear nowhere: not in a search, a
top, the trends, the recommendations, a filmography or a franchise, and they
cannot be opened or added. The mark is TMDb's own and has nothing to do with the
age rating of an ordinary film. There is no setting for it.

- **A title of a library that gets the mark later** disappears from Nest and
  Planned with its counts. Nothing of it is lost: when TMDb takes the mark back,
  it is there again with its list, dates and chosen pictures.
- **A person** is hidden only when TMDb flags them and no ordinary work of theirs
  is known. In the cast of an ordinary title the name of a person who is not in
  the catalogue is plain text without a link.
- **A franchise** loses the film, and its counts and progress follow (§ 9).

How it works: `DATABASE.md`, "Adult content".

---

## 1. Discover

1. Before typing, the page shows "Trending this week": up to 24 movies
   and series from TMDb, when the list was last refreshed, and an Update
   button with a `(?)` tooltip.
2. Typing a title (optionally with a 4-digit year) hides the trending
   panel and shows up to 24 results under "Search results".
3. A card shows a badge when the title is already in Nest or Planned.
   Hovering reveals "Add to Nest", "Add to Planned" and "View Details",
   which opens the title in the DeepDive window.

Rules:

- **Search is database-first.** The local catalogue is asked first and
  TMDb only when it has too few hits; local hits come first, duplicates
  are removed by `(mediaType, tmdbId)`. When TMDb fails, the local hits are
  shown with a line that some titles may be missing; without one the search
  says that TMDb is unavailable, never that nothing was found.
- **Trending is refreshed by the user, not by a schedule.** The first
  visit fetches it once; after that the list stays as it is - for weeks
  or months - until the user presses Update, which is then locked for
  12 hours. The "last updated" label makes that visible. The list is
  kept in the browser (`localStorage`, key `discover:trending:v2`).
- **The library is read once**, in its slim form, when the page opens.
  After an add the page updates its own marks instead of reading the
  library again.

## 2. Adding to the library, moving, Undo

A title can be added to Nest or Planned from every surface that shows
catalog titles: Discover, a filmography, a top, a franchise, "More like
this" and the DeepDive window. All of them go through one helper,
`lib/library-actions.tsx → performLibraryAction`, so the request and the
toasts are the same everywhere.

- The surface shows the new state at once and takes it back if the
  server refuses.
- The success toast ("Added to Nest!", "Added to Planned!", "Moved to
  Nest!") stays for 8 seconds and has an **Undo** button. Undo of an add
  removes the title from the library; undo of a move sends it back with
  the date it had before, so it does not look newly added.
- Undo is offered only when the server confirmed that this click changed
  something (`API_FLOW.md`, "The library: add, move, delete and Undo"),
  and the surface is put back only after the server confirmed the
  reversal.
- Not covered by Undo: the folder import and "Move multiple".
- The folder import never moves a title that is already in the library,
  whatever destination was asked: the user's placement wins
  (`BULK_IMPORT.md`, "Conflict policy").
- A new row gets the Watchlist mark, whatever its destination (§ 3).

**Labels and buttons** - the same convention on all surfaces. What can
still be done is an outline button; what is already so is a status label
(`LibraryBadge`): a solid round pill with white words, a check mark and no
border, so that it cannot be taken for one more button. Nest is green,
Planned is sky blue, in both themes. Over a poster it is a tinted bar on
hover and a small tag in the corner.

**The action row of an opened title that is not a library row** (the
DeepDive window, the Top 100 pane) has two slots, Planned on the left
and Nest on the right:

- not in the library: `[Add to Planned]` `[Add to Nest]`;
- in Planned: the "Planned" label and `[Move to Nest]`;
- in Nest: the "In Nest" label alone, across the row.

The Watchlist toggle and Delete are not there: they belong to `/nest`
and `/wishlist`.

## 3. The Watchlist mark

- A bookmark next to a title toggles the mark. In Nest it marks what to
  watch from the collection, in Planned what to watch next. It is
  independent of the two lists.
- Titles without the mark are what the crossed-out "Watchlist" filter
  shows.
- Random Pick can choose from the marked titles only (§ 4).
- The open title stays open when its mark is taken off, also when the
  active filter no longer lists it (§ 5a).

## 3a. Edit Watchlist - many titles at once

1. On `/nest` or `/wishlist` press **Edit Watchlist**, the icon button
   with a checklist beside the search. While the mode is on, that row
   shows **Save** and an **X** in place of the two bulk-edit icons.
2. Each row shows a checkbox instead of its rating. Until the user
   touches a row, the checkbox shows whether the title has the mark now.
3. Rows are ticked freely. The line under the search shows `In
   Watchlist: X / Y` with `Select all` and `Remove all`, which act on
   the rows the current filter shows.
4. **Save (+X / -Y)** applies the difference; with nothing changed it
   says "No changes" and is disabled. Cancel and Esc leave without
   applying.

Rules:

- **The draft is a difference, not a copy.** The mode remembers only
  what the user ticked or unticked; every other row shows its own mark
  as it is now. So a title that comes back while the mode is on - by
  Undo, or after a refused delete, move or save - keeps its mark, and
  Save does not take it off.
- Save is applied on screen at once and the mode is left; the request
  runs behind. Until it answers, the single-title buttons of the open
  title (Watchlist, Move, Delete) are disabled, so that a click cannot
  race the bulk change; two bulk changes in a row keep them disabled
  until both have answered. A refusal puts every changed mark back.
- Keyboard: ArrowUp / ArrowDown move a focus ring through the whole
  list, turning pages as needed; Enter toggles the focused row; a click
  on a row moves the ring there, so the arrows go on from the click.
- The mode is not remembered: Save, Cancel, Esc or leaving the page end
  it. The tick of a title that leaves the page while the mode is on is
  dropped; nothing may rely on a selection surviving a refresh of the
  page's data.

## 3b. Move multiple (Nest ↔ Planned)

1. Press **Move multiple**, the icon button beside the search. The
   direction follows from the page and is never chosen: on `/nest` to
   Planned, on `/wishlist` to Nest; the tooltip names it. The button is
   deliberately not called "Move to Planned": those are the words of the
   button under the poster, which moves the one open title.
2. Each row shows an arrow glyph instead of its rating, coloured when
   ticked. Nothing is ticked on entering: the ticks select titles for an
   action, they are not a state.
3. **Move N to ...** asks for confirmation in a dialog. Esc in the
   dialog closes only the dialog and keeps the ticks; while the move is
   on its way it does nothing.
4. The moved rows leave the page at once. Their Watchlist mark does not
   change, as with a single move. If the open title is among them, its
   neighbour opens (§ 5a).
5. A refusal returns every row to its own place in the list - titles of
   equal rating are listed in the order of adding, so another place
   could be another page - and the open title and the position too,
   unless the user has changed them since.

The two modes share the checkboxes, the frozen details pane and Esc, and
only one of them can be on at a time.

## 4. Random Pick

1. Narrow the list with filters or the search.
2. Choose what to pick from: **Watchlist** (the shown titles that have
   the mark) or **Filtered List** (everything shown). The choice is
   remembered with the rest of the view (§ 5a).
3. Press **Random Pick**. One title opens at once and the list goes to
   its page. Neither waits for the server or for an animation.
4. In Watchlist mode the picked title loses its mark, so it does not
   come up again until it is marked again. In Filtered List mode nothing is
   written.
5. Under the Watchlist filter the picked title leaves the list with its
   mark. It stays open on the right, and the list stays on its page.

Rules:

- **No repeats within a pool.** A title does not come up again until
  every title of the pool has; another pool starts over.
- **One pick at a time in Watchlist mode.** Until the server has
  answered, the button takes no second pick - without losing the
  keyboard focus. A refusal brings back the mark, the title that was
  open and the page, unless the user has changed them since, and a toast
  says so.
- The button is disabled when there is nothing to pick from.
- **The opening shot.** The picked title comes in with a frame of the film
  over the details pane - the user's own background of the title, else its
  backdrop, else the colours of its poster - and the title in its middle.
  One light crosses all the lines of the title at once, a star flares up on
  the last letter of the top line, then the title goes to its place and the
  page comes up around it: about 2.5 seconds, and the page is covered for
  1.4 of them. It plays only there, only for a pick, and only when animations
  are on and the browser does not ask for reduced motion.
  - The dark theme has a golden light and black bars above and below the
    frame; the light theme a neon blue light and bars in the colour of the
    page. The title is white in both, so the frame is dimmed behind it.
  - The shot alone waits for the details of the title and for the picture,
    but no longer than 1.2 seconds from the click; then it goes on without
    them.
  - A click on the shot ends it, and so does opening another title. A pick
    made while it plays starts it over.
  - Nothing in the pane shifts or changes its size meanwhile
    (`components/opening-shot.tsx`).

## 5. Filters and search

- Nest and Planned have the same filters: type (movies / series),
  with or without the Watchlist mark, recently added (24 hours, 7 days, 30 days - by
  the date a title entered the list it is in), director or writer, star,
  genre, year and franchise. Counters show how many titles match;
  "Reset" clears everything.
- **Filtering happens in the browser.** The server sends the whole page
  of the library once; no filter is a request.
- **Filters are faceted.** Each list of options shows only what would
  not give an empty result with the other filters as they are. A filter
  whose value has disappeared from its list is cleared - but not while
  the library is empty: then no list offers anything, which says nothing
  about the filter.
- The Franchise filter offers the franchises of the shown titles that
  have at least two released films.
- Long lists of people (more than 200 names) open with a "Type to
  search" hint and show only matches, at most 200; genres and years
  always show everything.
- **Search** is by title and genre, ignores diacritics and treats
  hyphens and dashes as word boundaries: "X Files" finds "X-Files",
  "spider man" finds "Spider-Man" (`lib/search-normalization.ts`).
- **Order**: by rating, ascending or descending. Titles of equal rating
  keep the order of adding, newest first.

## 5a. The list: position, open title, number of rows

How the left list of `/nest` and `/wishlist` and the title open on the
right belong together. `components/dashboard.tsx` owns all of it;
`components/media-list.tsx` draws one page and reports what the user
does and how much room it has; the calculations are pure functions in
`lib/list-position.ts`. (`/franchises` has a list of its own,
`components/franchises/franchises-list.tsx`. It shares the number of rows
and stands at a row too, but always goes to the open franchise.)

### Which title is open

| What happens | Open title | List |
|---|---|---|
| Filter changed | none | page 1 |
| Order changed | the first one (none during a search or in a bulk edit mode) | page 1 |
| Typing in the search | none | page 1 |
| Search cleared | the first one (none in a bulk edit mode) | page 1 |
| Row, arrow key, Random Pick | that one | its page |
| Page turned | stays | that page |
| The title drops out of the filter (its mark taken off) | stays | stays |
| The title leaves the library (delete, move, bulk move, DeepDive, another tab) | the next one in the order shown, else the previous, else none | goes along if it was following the title |
| Titles come or go with none open | none | stays |
| Undo of a move | the title that comes back | its page |

- `selectedId === null` is the only "nothing open". Nothing opens as a
  side effect of paging or of a list that got shorter.
- Arrow keys with no open title in the list enter the page on screen:
  Down takes its first row, Up its last.

### Where the list stands

- The state is a row, not a page: `{ index, id }`. `id` is the title the
  list follows - set by opening one, or by turning to the page that
  holds it - and null while the user only turns pages. `index` is the
  row to stand at when there is nothing to follow, or when the title is
  not in the list.
- The page, the number of pages and the rows are computed from it at
  render (`resolvePosition`), never stored. A row past the end becomes
  the last one there and then.
- There is one order, `listedMedia`: filters, search, rating. The page,
  the neighbour and the first row all come from it.

### How many rows

- As many rows of one line as the box of the list has room for, at least
  one, with no upper limit: `(height + gap) / (row + gap)`, rounded
  down. About 11 on a 1366x768 screen, 21 on Full HD, 33 on 4K at
  125 %, 45 on 4K at 100 %.
- The list measures before the first paint and then with a
  `ResizeObserver` (`hooks/use-rows-that-fit.ts`, also for
  `/franchises`). It reads the height of the box and the styles of a
  row, which the number of rows does not change, so a measurement never
  causes another.
- When the height changes, the row the list stands at stays on screen,
  and the page comes back when the height does. Rows come and go at
  once, without the animations of a delete or a page turn.
- A title of two lines is not cut; its page scrolls a little.
- The bulk edit modes do not move the rows: their bar is left out of the
  calculation, the rows there are a little lower instead.
- The loading state (`components/dashboard-skeleton.tsx`) shows the same
  rows in the same places. Keep it in step with the list.

### What is kept, and how it comes back

- `sessionStorage`, one entry per page (`dashboard:nest`,
  `dashboard:wishlist`): the open title or null, the position, the sort
  direction, the filters, the search and the mode of Random Pick. Not
  the edit mode.
- It is restored before the first paint. Until then the right pane is an
  empty frame, and no details are asked for: the server cannot know the
  saved view.
- No saved selection - a first visit - opens the first title shown. A
  saved null stays null. A saved title that has left the library is
  replaced by its neighbour - but only when the refresh asked for on
  mount confirms it: the copy of the page a browser Back shows first may
  be an old one, without a title added since.
- An empty library saves the sort and the filters, but no selection:
  having no titles is not the same as having closed one. The first
  titles to come are met as on a first visit.

### An operation that ends later

The user's last step wins. An operation that changes the view
(`beginOperation` in `Dashboard`) notes the user's steps as it begins.
When it ends - or is refused - it changes the open title and the
position each only if the user has not changed it since. The data change
all the same: a mark taken off stays off, a refused delete brings its
row back.

---

## 6. Title details

The same details show on `/nest` and `/wishlist` (the right pane), in
the Top 100 pane and in the DeepDive window.

- **The title** is in the font of the system, 32px, and 27px on
  screens up to 1080px tall. A long title gets smaller, by up to 3/8, to
  keep to two lines where it can.
- **Content**: a header with the title, the tagline and one line of
  facts (rating · year · type · runtime, or the number of seasons); a
  row of chips - Trailer, IMDb, Top 10, Franchise, More like this; then
  three cards: **Overview** (genres, description), **Cast & crew**
  (every name opens that person), **Details** (budget and revenue, or
  episodes and episode runtime; country, production, awards).
- **Loading**: the list rows of `/nest` and `/wishlist` carry only what
  a row shows. Description, poster, trailer, people and the rest arrive
  when a title is opened, so the backdrop too appears only then. The
  frames, "Watch via TMDB" and, where the list does not know it, the
  franchise are asked for apart, for one title a second at most, so that
  moving fast with the arrow keys does not ask for every title passed. The
  one the user stops at is asked for within a second; a title opened after
  a second of rest does not wait.
- **Chips**: Trailer shows when the title has a YouTube trailer and
  plays it in a dialog on the page. IMDb shows when the title has a
  well-formed IMDb id and opens IMDb in a new tab. **Top 10 of ...**
  opens the DeepDive window on the top by rating of the title's year (movies)
  or decade (series), and shows only where there is one: movies from 1950,
  series of the decades the tops cover. **Franchise**:
  § 9. **More like this** opens TMDb's recommendations for the title,
  each with the user's library status.
- **Actions of a library row**: Add to / Remove from Watchlist, Move to
  Planned / Nest, Delete - one row on every screen. A single move is not
  confirmed by a dialog: its toast has Undo (§ 2). Undo waits for the
  move's own request to finish; if the undo is not confirmed, the row is
  shown as moved again and the page is refreshed from the server.
- **The poster** is 420px wide and grows on `/nest`, `/wishlist` and the
  Top 100 where the pane has room to spare: up to 497px, with at least
  40rem left for the text beside it, and only as far as it brings no
  scroll to a pane, very long texts aside (`lib/details-poster.ts`). Screens up to 1080px tall and the
  DeepDive window keep 420px. The loading state follows the same rule.
- **The background** of the pane is the title's TMDb backdrop
  (`lib/backdrop-background.ts`): it covers the surface, stays put while
  the content scrolls, and is darkened (lightened in the light theme)
  where text lies over it.

### Frames

A title's frames are TMDb's backdrops without a language, with
re-uploads of one image hidden and the title's own backdrop first. TMDb
does not mark which backdrops are frames of the film; promotional art
collects the votes, so the **Frames** card shows those with at most 2
votes - a heuristic. The card shows four frames (eight in two rows in a
large window) and opens a gallery: the frame large, arrows and ← →,
"n / N", a strip of all frames. Leafing in the gallery never changes the
background.

On `/nest` and `/wishlist` only, the user can choose the background of a
title:

- A switcher at the right of the title - "no background", previous,
  "n / N", next, an eye, a pin, a reset - leafs through the frames behind
  the pane as a preview. While the frame on screen is not the saved one,
  the pin saves it and the reset goes back to the saved frame, saving
  nothing. Without saving, another title or a reload shows the saved
  frame again.
- The eye hides the details for a while, to see the frame whole.
- "No background" turns the frame off for the title; turning it back on
  shows the frame chosen before. Choosing a frame also turns a
  background back on. The gallery there has "Set as background" too.
- In the DeepDive window and the Top 100 pane the background is the
  title's own backdrop and cannot be changed.

### Poster picker

On `/nest` and `/wishlist` a click on the poster of a library row opens
the picker: every poster TMDb has for the title, best-voted first, with
re-uploads of one poster hidden.

- **Language chips**: English, the title's original language and the
  browser's language, each only when TMDb has posters in it, plus
  Textless. When none of the three has posters, every language present
  is listed. The first chip is selected on opening.
- The poster shown now carries a check mark. A pick is saved first and
  shown after: a spinner on the tile, and the window closes when the
  server has answered. A failure keeps the window open for another try.
- "Reset to default" goes back to the catalog's poster.
- The choice is the user's own: nobody else sees it, and the catalog row
  does not change.

### Where to watch

For a title that can be watched somewhere in the user's country, the
details show a **Watch via TMDB** button. It opens TMDb's page for the
title in that country, in a new tab, where the services and their own
links are listed.

- **Nothing is shown when there is nothing to show**: no button and no
  placeholder for a country without data.
- The app does not list the services itself. TMDb's data names services
  that do not carry the title in many countries, so a list in the app
  would mislead; a line under the button says that availability on TMDb
  may not be accurate.
- **Attribution is required** wherever the button shows: "Powered by
  JustWatch · Source: TMDB". The data is JustWatch's, licensed through
  TMDb.
- **The country is found automatically**, once per browser session, from
  the browser's time zone, and stored on the account; an account starts
  with `UA`. If saving it fails, the next title opened on `/nest` or
  `/wishlist` tries again.
  There is no control for changing it by hand.
- Free-with-ads offers are left out: stream, rent and buy only.
- The answer for a title is kept by the page until a reload
  (`API_FLOW.md`, "Cache headers").

---

## 7. Top

`/top-movies` shows tops of movies and series. One bar:
**Movies | Series**, the ranking, the mode with its picker, and the size.

- **Mode**: All-Time, or **Year** for movies / **Decade** for series.
  The year or decade picker shows only in that mode. Years start at 1950,
  for Top Grossing at 1920; decades run from the 1960s to the 2020s.
- **Ranking**: one list in two groups. A `(?)` beside it explains the chosen
  one.

  | Ranking | `sort` | Goes by | For |
  |---|---|---|---|
  | Top Rated | `rating` | TMDb's rating | movies, series |
  | Most Voted | `votes` | the number of votes on TMDb | movies, series |
  | Top Grossing | `revenue` | the worldwide revenue | movies |
  | Top Profit | `profit` | revenue minus budget | movies |
  | Top ROI | `roi` | that difference as a percentage of the budget | movies |

  TMDb has no revenue and no budget of a series, so the second group, Box
  office, is not there for series.
- **Size**: Top 10, or the whole top: up to 30 places in a year or a decade
  (Top 30), up to 100 of all time (Top 100). They are a maximum: a top with
  fewer titles that meet its conditions is shorter and is not filled up.
- Top 10 is a mosaic of ten tiles that fills the screen - the higher the
  place, the bigger the tile; places 1-3 carry a wreath in gold, silver
  and bronze. The whole top ("the Top 100" in the other sections) looks like `/nest`: a list of all its places
  on the left (no pages, no search, no bulk edit), the open title's
  details on the right, with Planned / Nest buttons instead of Watchlist /
  Move / Delete and without a choice of poster or background. A row is
  tinted when its title is in Nest or Planned. A row and a tile show the
  number that the top goes by.
- A tile of the Top 10 opens the title in the DeepDive window; a row of
  the whole top opens it in the pane (the first place is open until a row
  is chosen; arrow keys move through the list). Until the details have
  arrived, or if they fail, the pane shows the row's own data and the
  next open tries again.

Rules:

- **The address is the state.** `?mediaType=&mode=&year=&decade=&sort=
  &size=` decides what is shown, so a link opens the same top. Without
  parameters the last choice of this tab is restored
  (`sessionStorage`, `topMovies:state`); a first visit shows movies,
  All-Time, by revenue, Top 10.
- **No invalid combination reaches the address.** Switching to Series
  turns Year into Decade, and back, and a ranking of the group Box office into
  Top Rated. In an address
  a year before the first one of the list opens that first year, a future
  one the current year, whose top may still be empty, and a year that is
  not a number the one that opens by itself. A decade without a top opens
  the 2020s, and the size of another list the whole top.
- **The year that opens by itself** is the latest one whose top shows at
  least 10 films, up to the current year, because a year that has just
  begun has almost none. It is worked out for each ranking apart: a top by
  revenue fills sooner than one by rating. Every year up to the current one
  can be chosen by hand, and only a chosen year is remembered. The list and
  its year come in one answer, so the picker is empty until then; when that
  answer fails, the page stays usable and the picker starts from the current
  year.
- **A rating top goes by TMDb's rating as it stands**, with no correction
  for age, popularity or the number of votes: the place follows from the
  number shown beside the title. Equal ratings: more votes first. The
  rating is compared in full, so of two titles shown with 8.3 the one with
  8.34 stands higher.
- **The vote floor is the only condition of entry**, and a new title that
  passes it takes the place its rating gives:

  | Top by rating | Votes needed |
  |---|---|
  | Movies, All-Time | 5,000 |
  | Movies of a year | a tenth of the level of the year, at least 100 |
  | Series, All-Time | 1,000 |
  | Series of a decade | 200 up to the 1980s, 1,000 from the 1990s |

  One number for every year does not work: TMDb's audience gives a film of
  the 1950s a fraction of a recent film's votes, so it leaves the old years
  empty or lets a film with a hundred enthusiastic votes lead a recent one.
  The **level of a year** is the number of votes of its 20th most-voted
  film in the catalog, as the median over two years on each side, and never
  lower than an earlier year's: the films of the latest years are still
  gathering votes.
- **A top of a year or a decade checks the votes when it is built**: its
  snapshot holds the titles that were chosen. Their order comes from the
  catalog each time, so it always agrees with the ratings on the screen, and
  the places behind the people leaderboard (§ 8) are the same ones. A title
  whose votes have fallen since stays until the next rebuild. An all-time top
  has no snapshot and checks the votes on every request.
- **Top Grossing** goes by revenue and has no vote floor: few votes mean an old film, or
  one of another country, as often as an invented one. It shows released films
  with a revenue alone, of a year and of all time: one without a release date, or
  with a date still to come, is left out, because without a floor nothing else stops
  an invented record. Of a year this is checked when the top is built. 100 places of
  a year are stored for the people leaderboard (§ 8), the page shows 30 of them.
- **Who is in the three other tops** follows from the numbers of the catalog at
  every read:

  | Top | Votes | Budget | Besides |
  |---|---|---|---|
  | Most Voted | 100 | - | equal votes: the better rated first |
  | Top Profit | 100 | $100,000 | the revenue is above the budget |
  | Top ROI, All-Time | 1,000 | $10,000 | the same |
  | Top ROI of a year | the floor of Top Rated of that year | $10,000 | the same |

  The floors keep out records that nobody has checked: TMDb's budgets and
  revenues are entered by its users, and a ratio multiplies an error of the
  budget. That is why ROI asks for more votes. A film whose budget or revenue
  TMDb does not know takes no part. **The difference is not the profit of a
  studio**: marketing and the share of the cinemas are not in it, and the hint on
  the page says so.
- A change of a floor or of the size of a top by rating or by revenue needs the
  snapshots of the years and decades rebuilt (`DATABASE.md`,
  "`TopMovieRanking`"). The other tops, also every all-time one, are computed on
  request: nothing is rebuilt for them, and the leaderboard does not read them.
- The tops come from the local catalog alone, so a title that is not in it is
  missing in them; the scripts that fill them also load the titles they need
  (`DATABASE.md`, "The titles that the tops need"). A year whose top is not built
  yet, a new or a future one, shows "No movies found for ...", on the page
  and in the DeepDive window.

## 8. People

1. `/people` opens on a leaderboard: Top Directors and Top Actors, by
   the places their titles hold in Top Rated by year and by decade and in Top
   Grossing by year (a first place gives 100 points, the hundredth gives 1); the
   other tops give no points. In a top by rating the
   places are those that `/top-movies` shows, and a title that is hidden or
   gone from TMDb has none. In a top by revenue they are the places of its
   last rebuild: when a film has been hidden or removed from TMDb since,
   `/top-movies` moves the films below it up, and here they keep their places.
   A film removed from TMDb goes on giving its points, a hidden one gives none.
2. Typing a name searches the people already in the catalog first -
   diacritics do not matter - and TMDb when the catalog has nobody.
3. A person found only on TMDb is stored when selected.
4. A person has two tabs. **Information**: the photo and facts, the
   biography, Known For. **Filmography**: cast and crew credits as
   poster cards with the person's role, each showing whether the title
   is in the library, with Nest / Planned / Details on hover.

Rules:

- **The person at the right stays until the user chooses another.**
  Switching between the two tops, searching and emptying the search box
  change only the list at the left. The first of the list opens by
  itself only while nobody is chosen.
- **Noise is left out of a filmography**: appearances as oneself, talk
  shows, award shows and "behind the scenes" entries; of the crew only
  authorship roles - Director, Creator, Writer, Screenplay, Story. Works on
  adult titles are left out as well.
- **A person is served from the catalog** when it is there, and refreshed
  in the background when it has aged (`DATABASE.md`, "Cache TTL
  policy"). Most people come with the credits of a title and have no details
  yet: those are fetched when the person is opened. When TMDb fails then, the
  name, the photo and the stored works are shown with a line that some details
  and works may be missing.
- The leaderboard is computed on request and kept in the server's
  memory for an hour.
- An add from a card and an add from the opened title show on both at
  once.

## 8a. Known For

- Up to 12 titles the person is most known for, as bare posters, three
  to a row; a click opens the title. A title without a poster shows its
  name. Beside the biography the posters are sized so that all twelve
  fit the screen; in a narrower window Known For moves under the
  biography and the tab scrolls.
- **By the primary role.** An actor's Known For ranks the titles they
  acted in; anyone else's - a director's, a writer's - the titles they
  worked on in their own department. So a director's Known For shows
  the films they directed, not one they had a cameo in.
- **Fame times quality**: the score grows with the title's number of
  votes and its rating. TMDb's `popularity` is deliberately not used: it
  follows what is airing now and puts talk-show appearances above iconic
  films.
- **One ranking across movies and series, with no quota of either.** A
  series role is weighed by the share of episodes the person was in: a
  guest in a long-running show nearly vanishes, a member of the main
  cast is lifted, so a signature series role can still beat the
  person's films.
- A movie and a series with the same TMDb id stay two titles; several
  roles in one title count once.
- The Filmography tab has a **Known For** order beside Newest, Oldest
  and Rating. It uses the same score but orders the whole list, whatever
  the role.

---

## 9. Franchises

A franchise is a TMDb collection: a chain of sequels such as a trilogy
or a long series of films. The interface always says "Franchise"; the
code and the API say "collection".

What TMDb collections do not cover, and the app therefore does not
either: shared universes as a whole (only their sub-series), crossover
films, and series - **franchises are movies only**.

**A franchise is shown only when it has at least two released films.** A film
that is adult or that TMDb has removed is no part of it and is not counted. A
collection with one released film and an announced sequel is not a
franchise yet; a collection TMDb has removed and one the owner has
hidden as a mere compilation are not shown anywhere.

### The Franchise chip

- The details of a movie that belongs to a franchise carry a
  **Franchise** chip. Cards and list rows carry no mark: the franchise
  shows only where a title is open.
- The chip opens the franchise in the DeepDive window: its films in the
  order of release, each with its status and Add buttons, then the films
  not out yet with a "Coming" tag, their date and the time left; those
  can only go to Planned.
- A click on a film opens that film in the same window; Back returns to
  the franchise.

### The `/franchises` page

Two views of the same data on one page: **discovery** - every franchise
known to the catalog, whether or not the user has any film of it - and
**tracking** - how far the user is through the ones they collect.

- **Filters** in a row on top, each with its count: **Popular**
  (everything), **In Nest** (at least one film in Nest), **In progress**
  (some, not all), **Completed** (all). The first is called "Popular",
  not "All", on purpose: the catalog knows the franchises of the films
  somebody has opened or added, not all of TMDb.
- **Only Nest counts.** A film in Planned shows its status but does not
  count towards progress or the filters. Only released films count.
- **The list** on the left has a search by name and pages with as many
  rows as fit (§ 5a), and no buttons. A row shows the name, `in Nest /
  films` and the percentage. Under Popular, franchises with a film in
  Nest are tinted.
- **The order is fixed**: by a score that multiplies the franchise's
  rating (the average of its films, weighted by their votes) by its
  fame (the votes of its released films). Rating alone would put three
  unknown films with one vote each above the best-known series. There is
  no sort control.
- **Something is always open**: the first franchise of the list, and
  when a filter or the search removes the open one, the first of what is
  left. Arrow keys move through the list, PageUp / PageDown by a page,
  Home / End to its ends - not while the search field has the focus.
- The filter, the search and the open franchise are not kept: the page
  starts on Popular each time.

The pane of the open franchise:

- **Frame on top**: the franchise's backdrop with its name, the facts
  (rating · number of films · first-last year · how many are coming and
  when the next one is) and a progress ring, "In your Nest X of Y". The
  poster lies over the lower edge of the frame; the overview runs beside
  it, two lines, with "More".
- **Films on a timeline**, the year at the left and a dot on the line:
  filled - in Nest, a ring - Planned, empty - missing, dashed - not out
  yet. Each film has its poster, rating and buttons (`Planned`, `Nest`;
  a Planned film gets `Nest` to move it). The poster or the title opens
  the film in the DeepDive window. Films not out yet come last, with the
  date and how far off it is, and can only go to Planned. A franchise of
  more than ten films gets lower rows.
- **Add all missing is closed**: `FRANCHISE_BULK_ADD_OPEN`
  (`lib/franchise-bulk-add.ts`) is `false`, the pane draws no buttons for
  it, and a missing film is added by the buttons of its row. The code is
  kept, and while it is open: "Add N missing to Planned" and "Add N missing
  to Nest" open a window with every released film that is in neither list,
  all of them ticked; the user unticks the ones to leave out, and only the
  ticked ones are added. A long list scrolls inside the window. One toast
  reports the whole batch and has one **Undo**, which reverses exactly the
  adds the server confirmed. What failed is named in the same toast and stays
  missing, so the buttons offer it again.
- An add made anywhere shows in the pane at once; the counts of the list
  follow from the server.
- **A franchise that turns out to be unavailable** while the page is open -
  deleted at TMDb, or hidden, as when all its parts are hidden as adult
  content - leaves the list with a toast, and its neighbour opens: the
  place in the list is kept.

### The franchise poster

A click on the poster in the pane opens a picker like the one for titles
(§ 6): the same chips, check mark, saving and "Reset to default". A
franchise has no original language, so the chips are English and the
browser's language. The choice is the user's own. The default poster is
the best-voted English or language-neutral one TMDb has for the
franchise.

---

## 10. Account

Sign-in, sessions and their rules: `docs/authentication-explained.md`.
What the user sees:

- **`/login`** is the one sign-in page and the way to get an account: a
  6-digit code and a link are emailed, either one signs in, once, within
  10 minutes; an address without an account gets one on its first
  sign-in. "Continue with Google" is the other way in. Because the first
  sign-in creates the account, the notice about the Terms and the
  Privacy Policy is on this page, under the form; its footer does not
  repeat the two links. The first screen is that of the landing page with
  the form in place of the text (§ 11).
- The form is there only once its scripts run: a field shown earlier would
  lose what was typed into it, and a button would send the address in the
  address bar. The heading comes with the page. The form begins at one height
  in every state, so that nothing jumps when a message appears.
- "Send a new code" kills the previous one. A code that expired or ran
  out of tries disables "Sign in" and points at "Send a new code".
- A request refused with a waiting time shows it and counts it down in
  minutes, and keeps the Send buttons off until it is up; "Sign in"
  stays usable. The refusal belongs to the address it was given for. It
  is display only: after a reload the form knows nothing and the server
  refuses again. A refusal without a time is shown as the server worded
  it, with no number and nothing switched off.
- **`/login/link`**, the page the emailed link opens, shows "Finish
  signing in" and a button. Only the button signs in; opening the page
  changes nothing. A dead link says why and leads back to `/login`.
- **Google**: there is no "link" or "unlink" control. A Google account
  is linked the first time it is used. A Gmail or Google Workspace
  address signs in at once; any other address is first confirmed with
  the emailed code, after which Google works right away. The link goes
  away only with the account.
- **Settings → Security** lists the browsers the account is signed in
  from (system, browser, last activity, "Current" on this one) and signs
  out any other one, or all of them at once - the current one included,
  which ends on the sign-in page. Each is confirmed in a dialog. An
  answer that could not be confirmed is reported as "couldn't confirm",
  never as "still active".
- **Deleting the account** takes two steps. Settings sends a
  confirmation email; nothing is deleted from that page. The link (valid
  30 minutes) opens `/settings/delete-account`, which shows the account
  and deletes it only when "Delete permanently" is pressed. Opening the
  link deletes nothing. The deletion is final
  (`docs/ARCHITECTURE_DECISIONS.md`).
- Settings also holds the display nickname.

## 11. Other pages

- **The landing page `/` and the sign-in page `/login`** need no database and
  share their first screen: the header, the sky and the wall of posters are the
  same elements on both. The wall goes on drifting on the way from one page to the
  other, in the same place, and nothing of it is loaded again; on any other page it
  is gone (`app/(public)/(entry)/layout.tsx`; why it is built so:
  `docs/ARCHITECTURE_DECISIONS.md`, "The pages before sign-in"). When `/login` is
  opened by its address, its posters wait until the form is ready.

  The posters of the wall and of the three fans are the titles chosen by hand in
  `lib/landing-images.ts` and no others. They load straight from TMDB's image host;
  where it keeps them is a setting of the server ("The images of the home page and
  the sign-in page" below).
  The marks "In Nest" and "Planned" on the wall are made up and the same for
  everybody. The pictures of the app hold its interface alone. Where a
  poster, a frame or a photo belongs they are see-through, and the real one is loaded
  from TMDB and lies below (`lib/landing-pictures.ts`): images of TMDB may be
  shown, but not kept in this repository.
  Each of these pictures has a copy 1240px wide (`*-small.webp`), which is
  loaded where it has enough pixels for the screen. A new picture needs a new
  copy made with `sharp`: `sharpen({ sigma: 0.5 })` after the reduction, WebP with
  `quality: 90, smartSubsample: true`. Without the first its letters are softer
  than those of the large file, without the second the thin coloured ones are
  paler.
  Until the page has loaded, the fans and the pictures of the app are fetched
  only when they come near, so that on a slow line the first screen does not
  wait for them; after that they come without scrolling.
  Signing in and signing up are one page, so every button leads to `/login`.
- **`/guide`** is the User Guide (below). It is static: the check of the session is all
  that it asks the database for.
- **`/terms`, `/privacy`** are static and describe passwordless sign-in
  and permanent self-service deletion. TMDB wants its attribution in a
  section named "About" or "Credits": it is "Credits" on `/terms`, with the
  logo and the same notice as the footer and the README - the words of
  TMDB's API terms, § 3.
- **`/auth/redirect`** is where a sign-in lands; it always leads to
  `/nest`.

### The images of the home page and the sign-in page

The setting `LANDING_IMAGES` says where TMDB keeps the 70 images of these pages,
one line for each: `movie:598 poster <file>.jpg`. It is optional. A line that is
missing or wrong costs its own image only: the wall and the fans close the gap, a
place in a picture of the app stays dark, and without the setting there are no
posters at all. The rest of both pages stays as it is. What is missing stands in the
log of the server, once at its start, after `[landing-images]`.

**To set it, and to renew it:**

1. `npx tsx scripts/landing-images.ts`, on a computer whose `.env` leads to a
   database with the catalogue. The script only reads. It asks TMDB whether each image
   is still there and prints the text; `| clip` puts it into the clipboard on Windows.
   When an image is missing, or was read from TMDB more than 180 days ago, it names it,
   prints no text and ends with an error.
2. Put the text into `LANDING_IMAGES`: in `.env.local` over several lines, in double
   quotes; at the host as the value of the variable. Never into a file that Git
   tracks: TMDB allows its data to be kept for six months (`DATABASE.md`, "Cache TTL
   policy"), and Git keeps it for good.
3. Start the server again: the setting is read at its start.

**It is renewed by hand, at the latest on the day that the script names**, 180 days
after the oldest of the images was read from TMDB. Nothing reminds of it. When the
catalogue itself was not refreshed meanwhile, the script names the same day again, and
after that day it gives no text: refresh those titles first.

Another title on the wall, in a fan or in a picture: change the lists in
`lib/landing-images.ts` or `lib/landing-pictures.ts`, then set the variable anew.

### The User Guide

Twelve sections in three groups (`components/guide/`), each with an address of its
own: `/guide#watchlist`. The bar of the contents stays at the top and marks the section
on the screen; in a window narrower than 1100px it shows the name of that section and
opens the list. The links are `Link`s of Next.js: after a plain `<a href="#...">` the
way Back from another page would change the address and leave that page on the screen.

The names of buttons, switches and pages in the text are those that the app shows.
When a change makes a text or a picture of the guide untrue: `AGENTS.md`,
"Documentation".

**The pictures** show real components of the app with a made-up library, nobody's own.
Like those of the home page they hold the interface alone and are see-through where a
poster or a frame belongs. There is one for each theme, and a browser loads those of its
own theme only. A phone shows the wide pictures scaled down, like every page after sign-in
(`docs/ARCHITECTURE_DECISIONS.md`, "The pages after sign-in are made for a desktop"). The
narrow ones, with a part of the screen on which the letters can still be read on a phone,
are shown in no window; they are kept for a layout for narrow screens. The files in
`components/guide/pictures/` and `lib/guide-pictures.ts`, which says where the images and
the numbers lie, are written together by one script that takes them from the present
components. It needs no server and no database, is kept outside this repository, and is run
by hand when the screens it shows have changed.

### The images of the User Guide

The setting `GUIDE_IMAGES` says where TMDB keeps the 30 images of the guide, written like
`LANDING_IMAGES` and optional like it: a line that is missing or wrong costs its own image
only. What is missing stands in the log of the server, once at its start, after
`[guide-images]`. Whose images they are is decided in `lib/guide-images.ts` and by the
pictures.

**To set it, and to renew it:**

1. `npx tsx scripts/guide-images.ts`. The script asks TMDB and no database; it takes
   `TMDB_API_TOKEN` and the present `GUIDE_IMAGES` from the environment files. An image
   that TMDB still lists for its title stays. For any other it takes the first choice of
   TMDB and names it: such an image has to be looked at in the guide.
2. Put the text into `GUIDE_IMAGES` and start the server again, as for `LANDING_IMAGES`
   above. Never into a file that Git tracks.

**It is renewed by hand 150 days after it was made, at the latest after 180.** The script
names both days; nothing reminds of them.

## 12. UI conveniences worth knowing

- **Theme and animations**: dark by default, no "system" theme; the user
  can switch animations off for the whole app. Both toggles are in the
  header. On the home page and on `/login` the switch stops the wall of posters
  where it is, and the logo. While the animations are on, the
  wall never stops, also not under the mouse. When the system asks for less
  motion, the wall and the logo stand still whatever the switch says. The home page, `/login` and the pages under it are always dark,
  from the first frame. That changes nothing about the theme the user has
  chosen: it stays saved and is back on every other page, `/terms` and
  `/privacy` among them, from the first frame as well. An address under
  `/login/` that does not exist shows the 404 page, which is black in both
  themes and becomes a dark page only when its scripts run: with the light
  theme saved, the mouse cursor is the light one until then.
- **One toast at a time**: a new toast replaces the one on screen.
- **Esc is the dialog's**: while a dialog is open, Esc goes to it - also
  when it refuses to close - and the toast stays with its Undo. A toast
  that was on the screen at such a press stays until its time is over: Esc
  does not close it later either, however the dialog was closed, so that a
  second quick press does not take the Undo away. Only with the focus
  inside the toast does Esc close it then. Any other toast is closed by
  Esc when no dialog is open.
- **The background and the VHS overlay** are pure visual layers with no
  state of the app.
- **The background is a galaxy**: a nebula, and white, blue, yellow and
  red stars before it, most of them small, some large and with rays. It is a
  still picture on every page, so that it does not draw the eye from what
  lies on it. After sign-in it lies on both
  sides of the panels and goes on under them, where the nebula fades out
  and the stars get fewer. On the home page and on `/login` it lies behind
  the whole page and scrolls with it; the bright stars go around the texts, the
  cards and the buttons of the home page, and the nebula fades out behind them.
  A faint cloud of its own lies on the left of the first screen, also under the
  text, where the nebula does not reach.
  `/login` has the same sky, star by star, and nothing of it changes on the way
  between the two: so it does not go around the form, and a star can lie behind
  a word there. The other pages before sign-in - `/login/link`, `/terms`,
  `/privacy`, the 404 page and the error page of the public part
  (`app/(public)/error.tsx`) - have the sky over the whole window, and it stays
  where it is when the page scrolls. On `/login/link` and on the 404 page, which
  are black in both themes, it goes around the content. The texts of the other
  three lie on a translucent ground of their own, as wide as the content; beside
  it the ground fades out into the sky (`components/sky-sheet.tsx`). These three
  follow the theme, and in the light one their sky is the dusk that the pages
  after sign-in have. `app/global-error.tsx` has no sky: it uses nothing that
  could be broken as well. The wall of posters is on the home page and on
  `/login` alone. Beside the
  panels there are about as many large stars as `/login` has in the same
  window. In the light theme the sky after sign-in is a dusk, because white stars do not show on the pale colour of the page; it
  fades out under the panels like the nebula, so a text beside them or
  near their edge needs a light ground of its own there. It also shows
  through the edges of the translucent panels and takes contrast from what
  is written there: a text of the usual size keeps at least 4.5:1 (WCAG AA)
  against what really lies behind it, measured on the page in both themes;
  the name of a shade does not answer that. After sign-in a window with no
  room beside the panels shows the plain colour.
- **The lists look alike on four pages** - `/nest`, `/wishlist`,
  `/franchises` and the Top 100: the pane, the search field with the
  count ("214 in Nest", or "150 / 214 in Nest" when trimmed), icon
  buttons, an accent bar on the open row (`lib/list-styles.ts`), the
  same width. The height of the panes is one value, `--pane-h` in
  `app/globals.css`; the Top 100 sets its own (`TOP_PANE_HEIGHT`).
- **The title font is served by the app itself** (`styles/fonts/`, with
  its licence), so the browser needs no outside font host.
- **Cursors**: the app draws its own, in the colour of the theme -
  indigo in the light theme, amber in the dark one: an arrowhead, a
  pointing hand over anything that can be clicked, "not allowed", "wait"
  and "help". Over clickable things it has to be a hand, and nothing is
  drawn next to the arrow - a picture beside the mouse reads as
  "loading". Text fields keep the system text cursor. Two sets, by
  theme; the pages that are always dark show the dark set. Pictures:
  `styles/cursors/`. Rules: the last section of
  `app/globals.css`, which maps every way a cursor keyword reaches an
  element here. A keyword it does not map (`cursor-grab`,
  `cursor-move`, ...) shows the system cursor until it is added there,
  for both themes.
