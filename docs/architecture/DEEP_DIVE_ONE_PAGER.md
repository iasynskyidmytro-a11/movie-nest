# DeepDive Modal — One-Pager

The single navigation modal for drilling down through media: `ranking → movie → collection → movie → …`.
One `<Dialog>`, mounted once; the body is swapped depending on the top of the stack.

---

## Problem → solution

**Before:** every surface had its own details modal; they stacked on top of each other (3 Radix dialogs with 3 backdrops and 3 "×"). The user could not tell which "Back" belonged to what.

**After:** one Dialog + a navigation **array-stack**. Back removes one level, closing clears the whole stack.
**UX rule:** never more than one navigation modal on screen.

---

## State model

- **The single source of truth is the `stack` array** (React `useState`). Everything else is a derived projection:
  `current = stack.at(-1)`, `isOpen = stack.length > 0`. No duplicated state.
- **Memory depth - `STACK_CAP = 20`**. When it is exceeded, the oldest levels are cut off **from the start**
  (the last 20 steps are kept). Real navigation is rarely deeper than 5.
- **An entry = a discriminated union of 5 kinds:** `movie` / `collection` / `topByYear` / `topByDecade` / `recommendations`.
  `kind` defines both the content and the identity fields.

---

## Data cache - why back does not refetch

- Every entry carries an optional **`resolvedData`** - the loaded payload, cached **on the entry itself**.
- Back navigation renders from this cache → **zero spinner, zero repeated request**.
- **Cache lifecycle = entry lifecycle:** `pop` → the cache goes with the level; `clear` → everything goes.
  There is no separate eviction / LRU / TTL logic, and no leaks.
- Transient `loading` / `error` - a separate local `useState` in the modal, **not** on the entry.

---

## Data loading

- **4 independent fetch effects** (collection / movie / ranking / recommendations). When `kind` changes, the local state of the other
  kinds is reset - so that back does not flash the leftover state of the previous level.
- **Cache-hit short-circuit:** if `resolvedData` is already there - the fetch does not start.
- **Two-layer protection against races:**
  1. a `cancelled` flag in the effect's cleanup;
  2. an identity guard inside `replaceCurrent` compares `id / kind / mediaType` (year + sort or decade for a ranking) once more with the snapshot
     taken at the start of the fetch → a quick `push` of `tv/123` over an in-flight `movie/123` will not put
     a foreign payload into the wrong level.

---

## Status synchronisation - a separate channel, not the stack itself

Status (in Nest / in Wishlist) is held **not by DeepDive** but by the app-wide **MediaStatusStore**.

- **Publishing:** any action calls `store.setStatus(...)`.
- **Fan-out:** the store sends one event to all subscribers.
- **Stack patch:** the DeepDive provider's subscriber runs the pure function `applyMovieStatusToStack`,
  which patches the status on the matching stack entries **by composite identity (mediaType + tmdbId)**.
- **Why the stack is patched:** when you go deeper, the upper levels are **unmounted** - their live per-card
  subscriptions are inactive; on back they render from the cache, so the cache has to be patched, otherwise
  there is a stale "Add" badge.

> The source of truth for status is the **store**; the cache in the stack is its **mirror** for unmounted levels.

---

## Optimistic update + rollback (the "apply returns rollback" pattern)

The owner is the **`useLibraryAddActions`** hook (the instance lives in `DeepDiveMovieContent`).

1. `applyOptimistic` (before the network): records `const prev = status`, publishes `next` to the store → the fan-out
   patches the stack and all surfaces. **Returns a `rollback` closure** that captured `prev`.
2. `performLibraryAction(...)` - the API call.
3. If `!ok` → the hook calls `rollback()` → re-publishes **the captured `prev`** → the same fan-out
   returns the old status everywhere. The store and the stack roll back **by one mechanism**; there is no separate
   "roll back the stack" logic.
4. "Undo" in the success toast runs the same `rollback()`, once the server has confirmed the reversal.

**Why a closure and not a snapshot at init:** `prev` is captured at the moment of the click (a fresh value);
a snapshot at the hook's start would be a stale-closure trap. A known limit: concurrent clicks faster than
a React re-render (documented as a V1 limitation).

---

## Composite identity (a cross-cutting invariant)

TMDb id `87108` = at once the film *Few Options* and the series *Chernobyl*. Any match/patch/key is
**only by `(mediaType + tmdbId)`**, never by `tmdbId` alone. Otherwise an update of the film would flip
the badge of the series with the same id (a real bug, now blocked by types: `mediaType` REQUIRED).

---

## Technology stack

| Layer | With what |
|---|---|
| State / navigation | React `useState` (the stack), `useCallback`+functional `setState` (stable handlers), `useMemo` (the context value), `createContext`/`useContext` |
| Modal | **Radix UI Dialog** - ESC / backdrop / "×" all come down to one `onOpenChange → clear()`; `sr-only DialogTitle` for a11y |
| Loading | **native `fetch`** in an async IIFE inside `useEffect` - **without React Query / SWR** (its own per-entry cache) |
| Status | its own `MediaStatusStore` on `useSyncExternalStore` (publish / subscribe / fan-out) |
| Icons / styles | `lucide-react`, Tailwind (adapts to low screens) |

---

## What to highlight in the talk (3 "wow" points)

1. **Stack as cache** - the data lives on the navigation entry; back is free, eviction is "free" too (gc together with the level).
2. **Separation of responsibilities** - DeepDive holds navigation, a separate store holds status; DeepDive is just one publisher+subscriber among many.
3. **Rollback through a closure** - `apply` returns an undo function with the freshly captured previous state; the store and the stack roll back with one publish.
