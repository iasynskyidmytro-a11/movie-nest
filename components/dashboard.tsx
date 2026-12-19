'use client';

import { useState, useMemo, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { MediaList } from "@/components/media-list";
import { MediaDetails } from "@/components/media-details";
import { CountersBar } from "@/components/counters-bar";
import { VhsOverlay } from "@/components/vhs-overlay";
import { useAnimation } from "@/contexts/animation-context";
import { FilterType, MovieFromSearch, PickerMode, RecentWindow } from "@/types/movie";
import { toast } from "@/hooks/use-toast";
import { UNDO_TOAST_MS, undoToastAction } from "@/lib/library-actions";
import { matchesSearch } from "@/lib/search-normalization";
import { LIST_START, neighbourOf, orderByRating, positionOnPage, resolvePosition, type ListPosition } from "@/lib/list-position";
import { splitPeopleNames } from "@/lib/people-names";
import { LIST_COLUMNS } from "@/lib/list-styles";
import { stripCollectionSuffix } from "@/lib/franchises-service";
import { useMediaStatusStore } from "@/contexts/media-status-context";
import { buildLibraryId, parseLibraryId } from "@/lib/library-id";
import type { MediaStatusEvent } from "@/types/media-status";
import type { TLibraryStatus } from "@/types/library-status";
import {
    belongsToDashboardMode,
    statusToDashboardWireFields,
    buildHydratedDashboardItem,
} from "@/lib/dashboard-deep-dive-sync";

interface DashboardProps {
    media: MovieFromSearch[];
    mode: 'nest' | 'wishlist';
}

function isValidName(s: string): boolean {
    const t = s.trim();
    return t.length > 0 && t.toLowerCase() !== "n/a";
}

function getAttributedPersons(item: MovieFromSearch): string[] {
    return Array.from(new Set([...splitPeopleNames(item.director), ...splitPeopleNames(item.writer)]));
}

function getStars(item: MovieFromSearch): string[] {
    return splitPeopleNames(item.actors);
}

function getGenres(item: MovieFromSearch): string[] {
    return (item.genre ?? "").split(",").map((s) => s.trim()).filter(isValidName);
}

function resolveType(item: MovieFromSearch): string | null {
    if (item.mediaType === 'tv') return 'series';
    if (item.mediaType === 'movie') return 'movie';
    return item.type ?? null;
}

function resolveYear(item: MovieFromSearch): string | null {
    return item.year ?? (item.releaseDate ? item.releaseDate.substring(0, 4) : null) ?? null;
}

// Keyed on TMDb collection id, not name, so two distinct collections with
// the same name never merge. The dropdown shows `collectionJson.name` via
// `stripCollectionSuffix`, like the /franchises sidebar.
function getFranchiseId(item: MovieFromSearch): number | null {
    return item.collectionJson?.id ?? null;
}

function getYears(item: MovieFromSearch): number[] {
    const raw = (resolveYear(item) ?? "").trim();
    if (!raw || raw.toLowerCase() === "n/a") return [];
    // "2015 - 2022" or "2015-2022"
    const range = raw.match(/^(\d{4})\s*[–-]\s*(\d{4})$/);
    if (range) {
        const start = parseInt(range[1]);
        const end = parseInt(range[2]);
        const years: number[] = [];
        for (let y = start; y <= end; y++) years.push(y);
        return years;
    }
    // "2020 - Ongoing" or "2020-Ongoing"
    const ongoing = raw.match(/^(\d{4})\s*[–-]\s*Ongoing$/i);
    if (ongoing) return [parseInt(ongoing[1])];
    const single = raw.match(/(\d{4})/);
    if (single) return [parseInt(single[1])];
    return [];
}

interface Filters {
    director?:  string | null;
    stars?:     string | null;
    genre?:     string | null;
    year?:      number | null;
    franchise?: number | null;
}

function applyFilters(base: MovieFromSearch[], f: Filters): MovieFromSearch[] {
    let result = base;
    if (f.director)  result = result.filter((item) => getAttributedPersons(item).includes(f.director!));
    if (f.stars)     result = result.filter((item) => getStars(item).includes(f.stars!));
    if (f.genre)     result = result.filter((item) => getGenres(item).includes(f.genre!));
    if (f.year)      result = result.filter((item) => getYears(item).includes(f.year!));
    if (f.franchise) result = result.filter((item) => getFranchiseId(item) === f.franchise);
    return result;
}

// Whether the browser says the user is fine with motion
// (`prefers-reduced-motion`). Where it cannot be asked, the answer is no.
function isMotionWelcome(): boolean {
    return typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
}

export function Dashboard({ media, mode }: DashboardProps) {
    const [localMedia, setLocalMedia] = useState<MovieFromSearch[]>(media);
    const [sortAsc, setSortAsc] = useState(false);
    const router = useRouter();

    // The app-level MediaStatusStore is Dashboard's status channel both ways:
    // handleMove / handleDelete / handleBulkMove publish via store.setStatus
    // after their local mutation, so other surfaces update without
    // router.refresh; the store.subscribeAll listener below drives bucket
    // membership + hydration. See docs/architecture/media-status-architecture.md.
    const mediaStatusStore = useMediaStatusStore();

    // This page's bucket and "removed from library" as TLibraryStatus
    // literals, shared by every handler's publish payload.
    const STATUS_THIS_BUCKET: TLibraryStatus = mode === 'nest'
        ? { inNest: true,  inWishlist: false }
        : { inNest: false, inWishlist: true  };
    const STATUS_OTHER_BUCKET: TLibraryStatus = mode === 'nest'
        ? { inNest: false, inWishlist: true  }
        : { inNest: true,  inWishlist: false };
    const STATUS_NONE: TLibraryStatus = { inNest: false, inWishlist: false };

    // No-op on a malformed id: every Dashboard id comes from buildLibraryId,
    // so a parse failure is a programmer bug, not user input.
    function publishStatus(libraryId: string, status: TLibraryStatus) {
        const parsed = parseLibraryId(libraryId);
        if (!parsed) return;
        mediaStatusStore.setStatus({
            tmdbId:    parsed.tmdbId,
            mediaType: parsed.mediaType,
            status,
        });
    }

    // The server-rendered `media` prop is the source of truth on mount; it is
    // synced into the local optimistic state whenever it changes, so external
    // mutations (e.g. in another tab) show up.
    const returningRef = useRef<Set<string>>(new Set());
    useEffect(() => {
        // A refresh asked for before an "Undo" comes without the title that is
        // on its way back: keep its row until a refresh brings it.
        media.forEach(m => returningRef.current.delete(m.id));
        const returning = new Set(returningRef.current);
        setLocalMedia(prev => {
            if (returning.size === 0) return media;
            const next = [...media];
            prev.forEach((m, i) => {
                if (returning.has(m.id)) next.splice(Math.min(i, next.length), 0, m);
            });
            return next;
        });
        // Drop ticked ids whose rows are gone (e.g. removed in another tab),
        // so the edit-mode counter / Apply payload never hold a phantom id.
        setTicks(prev => {
            const next = new Map(Array.from(prev).filter(([id]) => returning.has(id) || media.some(m => m.id === id)));
            return next.size === prev.size ? prev : next;
        });
    }, [media]);

    // Refresh on mount so browser Back cannot restore a stale Nest/Wishlist
    // snapshot after a mutation from ANY surface: the RSC `media` prop is
    // cached on first visit, and the reseed effect would copy that snapshot
    // into localMedia, resurrecting deleted / moved rows or hiding new ones.
    // Empty deps: once per mount (incl. a Back remount). The per-mutation
    // router.refresh() calls stay for same-session immediacy.
    useEffect(() => {
        router.refresh();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Lazy-loaded details (overview, poster, trailer, people, ...). The
    // `media` prop carries only list fields to keep the payload small; full
    // details come from GET /api/movies/[id] on selection and are cached here,
    // keyed by library id (`tmdb-{mediaType}-{tmdbId}`).
    const [detailsCache, setDetailsCache] = useState<Map<string, MovieFromSearch>>(
        () => new Map()
    );

    // ─── DeepDive status sync ────────────────────────────────────────────
    // Status events from other surfaces (e.g. the DeepDive modal) are matched
    // by COMPOSITE identity (mediaType + tmdbId): /nest and /wishlist mix
    // media, and a movie and a series can share a TMDb id. An event that takes
    // a listed row out of this page's bucket removes it; one that keeps it
    // patches the wire fields; a title not listed yet whose status belongs
    // here is fetched from the read-only /api/media/{type}/{tmdbId} and
    // inserted, with client-side timestamps so "recent" shows it at once.
    //
    // Races: inFlightHydrationsRef de-dupes fetches per libraryId;
    // latestStatusRef holds the newest status, so a fetch that resolves after
    // the user moved the title away is discarded; localMediaRef lets the
    // synchronous store fan-out read the current list; the insert re-checks
    // `prev.some` against a double insert.
    //
    // Bucket membership is the only per-item status this page shows, so there
    // is no per-card useMediaStatus overlay. No router.refresh: updates are
    // local. The listener NEVER calls store.setStatus (it would loop).
    const localMediaRef        = useRef<MovieFromSearch[]>(localMedia);
    const inFlightHydrationsRef = useRef<Set<string>>(new Set());
    const latestStatusRef       = useRef<Map<string, TLibraryStatus>>(new Map());

    useEffect(() => {
        localMediaRef.current = localMedia;
    }, [localMedia]);

    const handleDeepDiveStatusChange = useCallback(function handleDeepDiveStatusChange(
        event: MediaStatusEvent,
    ) {
        const libraryId = buildLibraryId(event.tmdbId, event.mediaType);

        // Always record the latest known status so any in-flight
        // hydration can re-check before inserting. Bounded growth:
        // unique per libraryId, cleared on hydration finally.
        latestStatusRef.current.set(libraryId, event.nextStatus);

        // Pure helpers in `lib/dashboard-deep-dive-sync.ts` (unit-tested).
        // MovieFromSearch carries only inWatchList + inWishList.
        const changes = statusToDashboardWireFields(event.nextStatus);
        const belongsHere = belongsToDashboardMode(event.nextStatus, mode);

        const alreadyVisible = localMediaRef.current.some((m) => m.id === libraryId);

        if (alreadyVisible) {
            // Path 1 - patch or remove.
            setLocalMedia(function patchLocalMedia(prev) {
                const idx = prev.findIndex((m) => m.id === libraryId);
                if (idx === -1) return prev; // raced ahead of us → no-op
                if (!belongsHere) {
                    return prev.filter((_, i) => i !== idx);
                }
                const target = prev[idx];
                const unchanged =
                    target.inWatchList === changes.inWatchList &&
                    target.inWishList  === changes.inWishList;
                if (unchanged) return prev; // same-reference no-op
                return prev.map((m, i) => (i === idx ? { ...m, ...changes } : m));
            });

            setDetailsCache(function patchDetailsCache(prev) {
                if (!prev.has(libraryId)) return prev;
                if (!belongsHere) {
                    const next = new Map(prev);
                    next.delete(libraryId);
                    return next;
                }
                const target = prev.get(libraryId)!;
                const unchanged =
                    target.inWatchList === changes.inWatchList &&
                    target.inWishList  === changes.inWishList;
                if (unchanged) return prev;
                const next = new Map(prev);
                next.set(libraryId, { ...target, ...changes });
                return next;
            });
            // If the removed row was open, the effect that watches for it
            // below opens its neighbour.
            return;
        }

        // Path 2 - fetch-on-miss hydration, only when the new status belongs
        // to this mode (otherwise there is nothing to add).
        if (!belongsHere) return;

        // De-dupe in-flight fetches for the same libraryId. Concurrent
        // events for the same id past this point only update
        // latestStatusRef (done above) and bail.
        if (inFlightHydrationsRef.current.has(libraryId)) return;

        inFlightHydrationsRef.current.add(libraryId);

        void (async () => {
            try {
                const res = await fetch(`/api/media/${event.mediaType}/${event.tmdbId}`);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const payload = (await res.json()) as MovieFromSearch;

                // The title is here already: an "Undo" on this page has put
                // its row back, with the user's own marks.
                if (localMediaRef.current.some((m) => m.id === libraryId)) return;

                // Race re-check: discard the hydration if the latest status
                // no longer belongs to this mode (moved again mid-fetch).
                const latest = latestStatusRef.current.get(libraryId);
                if (!latest) return; // shouldn't happen — we set it above
                if (!belongsToDashboardMode(latest, mode)) return;

                // The endpoint returns user-agnostic flags and createdAt=null;
                // the helper applies the latest status and stamps client-side
                // timestamps, so the row is bucketed and in "recent" at once.
                const hydrated = buildHydratedDashboardItem(
                    payload,
                    latest,
                    new Date().toISOString(),
                );

                setLocalMedia(function insertHydratedItem(prev) {
                    // Second guard against a double insert, if another path
                    // or a parallel hydration already added it.
                    if (prev.some((m) => m.id === libraryId)) return prev;
                    return [hydrated, ...prev];
                });
                setDetailsCache(function cacheHydratedItem(prev) {
                    if (prev.has(libraryId)) return prev;
                    const next = new Map(prev);
                    next.set(libraryId, hydrated);
                    return next;
                });
            } catch (err) {
                // Soft failure — leave Dashboard state untouched. The
                // user will see the new item on next natural navigation
                // to /nest or /wishlist that re-mounts the page.
                console.warn(`[dashboard] media-status hydration failed for ${libraryId}:`, err);
            } finally {
                inFlightHydrationsRef.current.delete(libraryId);
                latestStatusRef.current.delete(libraryId);
            }
        })();
    }, [mode]);

    useEffect(function subscribeMediaStatusUpdates() {
        return mediaStatusStore.subscribeAll(handleDeepDiveStatusChange);
    }, [mediaStatusStore, handleDeepDiveStatusChange]);

    // The open title; null - none. A title stays open when it drops out of
    // the list (a filter, its Watchlist mark) and is replaced only when it
    // leaves the library.
    const [selectedId, setSelectedId] = useState<string | null>(null);

    // Where the list stands. The page follows from it at render (see
    // `resolvePosition` below) and is stored nowhere.
    const [position, setPosition] = useState<ListPosition>(LIST_START);
    // As many rows as MediaList has room for. Null until it has measured that,
    // before the first paint; the server renders 24, which nobody sees.
    const [measuredPageSize, setMeasuredPageSize] = useState<number | null>(null);
    const pageSize = measuredPageSize ?? 24;
    // False until the saved view is restored (see STORAGE_KEY below).
    const [hasHydrated, setHasHydrated] = useState(false);
    // For a library without titles - before the first ones come, and again
    // once the last one is gone: how the next ones are met. 'first' opens the
    // first one shown, 'saved' keeps the selection as restored, also none.
    // Null while there are titles. Having none is not the same as having
    // closed one.
    const awaitingTitlesRef = useRef<'first' | 'saved' | null>('first');
    const isOpenTitleHere = selectedId !== null && localMedia.some(m => m.id === selectedId);
    // The first copy of the page can be an old one (browser Back), without a
    // title added since. Whether a saved title missing from it has left the
    // library is for the refresh asked for on mount to say.
    const [firstCopy] = useState(media);
    const isOpenTitleAwaited = selectedId !== null && !isOpenTitleHere && localMedia.length > 0 && localMedia === firstCopy;

    // The view as it is now, and the user's steps on it, counted - see
    // `beginOperation`.
    const viewRef      = useRef({ selectedId, position });
    const userStepsRef = useRef({ selection: 0, position: 0 });
    useLayoutEffect(() => {
        viewRef.current = { selectedId, position };
    }, [selectedId, position]);

    // Opens a title and brings the list to its page. A title that is not in
    // the list leaves the list where it is.
    const openTitle = useCallback((id: string | null) => {
        setSelectedId(id);
        setPosition(prev => ({ index: prev.index, id }));
    }, []);

    // The same, done by the user: a row, an arrow key.
    const chooseTitle = useCallback((id: string) => {
        userStepsRef.current.selection++;
        userStepsRef.current.position++;
        openTitle(id);
    }, [openTitle]);

    // Another list to look at (filter, sort, search): its first row, with the
    // given title open.
    function startOver(opened: string | null) {
        userStepsRef.current.selection++;
        userStepsRef.current.position++;
        awaitingTitlesRef.current = isLibraryEmpty ? 'first' : null;
        setSelectedId(opened);
        setPosition({ index: 0, id: opened });
    }

    function turnPage(target: number) {
        userStepsRef.current.position++;
        setPosition(positionOnPage(listedMedia, target, pageSize, selectedId));
    }

    // The open title has left the library and `next` takes its place. A list
    // the user has turned to another page stays there.
    const replaceOpen = useCallback((id: string, next: string | null) => {
        setSelectedId(next);
        setPosition(prev => (prev.id === id ? { index: prev.index, id: next } : prev));
    }, []);

    // The user's last step wins over an operation begun before it. Call this
    // as one begins - that is a step too. Whenever the operation ends, `open`
    // and `putBack` change the open title and the position each only if the
    // user has not changed it since.
    function beginOperation() {
        const before = viewRef.current;
        const steps  = userStepsRef.current;
        const selectionStep = ++steps.selection;
        const positionStep  = ++steps.position;
        return {
            open(id: string) {
                if (steps.selection === selectionStep) setSelectedId(id);
                if (steps.position === positionStep) setPosition(prev => ({ index: prev.index, id }));
            },
            putBack() {
                if (steps.selection === selectionStep) {
                    setSelectedId(before.selectedId);
                    if (awaitingTitlesRef.current !== null) awaitingTitlesRef.current = 'saved';
                }
                if (steps.position === positionStep) setPosition(before.position);
            },
        };
    }

    // Random Pick opens its title at the click, and the effect of the theme
    // switch plays over the pane meanwhile - only there, and only for a pick.
    // `pickEffect` is the number of the effect that is playing, 0 for none: a
    // pick made while one plays starts it over, and an effect that ends does
    // not take a newer one away.
    const { animationsEnabled } = useAnimation();
    const [pickEffect, setPickEffect] = useState(0);
    function pickTitle(id: string) {
        const pick = beginOperation();
        pick.open(id);
        if (animationsEnabled && isMotionWelcome()) setPickEffect(n => n + 1);
        return pick.putBack;
    }

    // Lazy-fetch full details when selection changes and cache miss. Cancel
    // in-flight on rapid re-selection so only the latest target lands in the
    // cache. Failures are swallowed — the slim list-shape entry still renders
    // (just without overview/poster/trailer); a retry happens on next select.
    // Nothing is asked for before the saved view is restored, nor for a title
    // that has just left the library (its neighbour opens next).
    useEffect(() => {
        if (!hasHydrated || selectedId === null || !isOpenTitleHere) return;
        if (detailsCache.has(selectedId)) return;
        let cancelled = false;
        void (async () => {
            try {
                const res = await fetch(`/api/movies/${selectedId}`);
                if (!res.ok) return;
                const data = (await res.json()) as MovieFromSearch;
                if (cancelled) return;
                setDetailsCache(prev => {
                    if (prev.has(selectedId)) return prev;
                    const next = new Map(prev);
                    // The mark may have been changed while the details were
                    // on their way.
                    const listed = localMediaRef.current.find(m => m.id === selectedId);
                    next.set(selectedId, listed ? { ...data, inWatchList: listed.inWatchList } : data);
                    return next;
                });
            } catch {
                // network error — leave cache untouched, slim entry still renders
            }
        })();
        return () => { cancelled = true; };
    }, [hasHydrated, selectedId, isOpenTitleHere, detailsCache]);

    function handleUpdate(id: string, changes: Partial<MovieFromSearch>) {
        setLocalMedia(prev => prev.map(m => m.id === id ? { ...m, ...changes } : m));
        setDetailsCache(prev => {
            if (!prev.has(id)) return prev;
            const next = new Map(prev);
            next.set(id, { ...next.get(id)!, ...changes });
            return next;
        });
    }

    // What opens when `gone` leave the library and `id`, the open one, is
    // among them.
    function neighbourWithout(id: string, gone: ReadonlySet<string>): string | null {
        return neighbourOf(id, listedMedia, listedMedia.filter(m => !gone.has(m.id)), listIndex);
    }

    async function handleMove(id: string, toWishlist: boolean) {
        const item = localMedia.find(m => m.id === id);
        if (!item) return;

        const cachedDetails = detailsCache.get(id);
        const originalIndex = localMedia.findIndex(m => m.id === id);
        const nextSelected = neighbourWithout(id, new Set([id]));
        // Derived from `toWishlist`, the same signal the PATCH body uses, so
        // the published status and the server mutation cannot disagree.
        // (Today it equals STATUS_OTHER_BUCKET: MediaDetails gates Move by
        // mode.)
        const movedStatus: TLibraryStatus = toWishlist
            ? { inNest: false, inWishlist: true }
            : { inNest: true,  inWishlist: false };

        // Takes the row out of this page's list: the move itself, and an
        // "Undo" that did not go through.
        const takeOut = () => {
            setLocalMedia(prev => prev.filter(m => m.id !== id));
            setDetailsCache(prev => {
                if (!prev.has(id)) return prev;
                const next = new Map(prev);
                next.delete(id);
                return next;
            });
            publishStatus(id, movedStatus);
        };
        // Puts the row back where it was and restores the pre-move bucket
        // status app-wide: after a failed move, and on "Undo".
        const putBack = () => {
            setLocalMedia(prev => {
                if (prev.some(m => m.id === id)) return prev;
                const next = [...prev];
                next.splice(Math.min(Math.max(originalIndex, 0), next.length), 0, item);
                return next;
            });
            if (cachedDetails) {
                setDetailsCache(prev => {
                    if (prev.has(id)) return prev;
                    const next = new Map(prev);
                    next.set(id, cachedDetails);
                    return next;
                });
            }
            publishStatus(id, STATUS_THIS_BUCKET);
        };

        const view = beginOperation();
        takeOut();
        // The button is under the open title, so its neighbour opens and the
        // list goes to it, also from another page.
        openTitle(nextSelected);

        const dest   = toWishlist ? 'Planned' : 'Nest';
        const origin = toWishlist ? 'Nest' : 'Planned';

        // Resolves to whether the move reached the server. Never rejects.
        const moved: Promise<boolean> = (async () => {
            try {
                const res = await fetch(`/api/movies/${id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    // A move writes only the bucket. `inWatchList` is a separate
                    // marker and must survive the move, so it is left out: the
                    // PATCH route updates it only when present.
                    body: JSON.stringify({ inWishList: toWishlist }),
                });
                if (!res.ok) throw new Error();
                // Refresh route cache after bucket membership changes so browser
                // Back cannot restore stale Nest/Wishlist snapshots.
                router.refresh();
                return true;
            } catch {
                putBack();
                view.putBack();
                toast({ variant: 'destructive', title: `Failed to move to ${dest}`, description: 'Please try again.' });
                return false;
            }
        })();

        // The date the row carried before the move ('' and null both mean
        // a legacy row without one). Sent back by "Undo" so the row does
        // not come back looking newly added; when the field is absent the
        // date is unknown and the server stamps "now" as for any move.
        const previousEnteredAt = item.bucketEnteredAt;
        let undoStarted = false;
        const undo = async () => {
            if (undoStarted) return;
            undoStarted = true;
            const undoView = beginOperation();
            // The move may still be on its way: an undo sent first could be
            // overtaken by it. And a move that failed has already been
            // rolled back above - the row is there, only to be opened.
            if (!(await moved)) {
                undoView.open(id);
                return;
            }
            returningRef.current.add(id);
            putBack();
            undoView.open(id);
            try {
                const res = await fetch(`/api/movies/${id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        inWishList: !toWishlist,
                        ...(previousEnteredAt === undefined ? {} : { bucketEnteredAt: previousEnteredAt || null }),
                    }),
                });
                if (!res.ok) throw new Error();
                router.refresh();
                toast({ title: `Returned to ${origin}`, description: item.title });
            } catch {
                // Not confirmed. Show the row as moved again and let the
                // refresh bring the server's state - the undo may have been
                // carried out even though no answer came back.
                returningRef.current.delete(id);
                takeOut();
                undoView.putBack();
                router.refresh();
                toast({ variant: 'destructive', title: "Couldn't undo the move", description: `"${item.title}" may still be in ${dest}.` });
            }
        };

        toast({
            title: `Moved to ${dest}`,
            description: item.title,
            duration: UNDO_TOAST_MS,
            action: undoToastAction(() => void undo()),
        });

        await moved;
    }

    async function handleSaveWatchlistDraft() {
        if (editMode !== 'watchlist') return;
        const { toAdd, toRemove } = editDiff;
        if (toAdd.length === 0 && toRemove.length === 0) {
            // No-op save — just exit edit mode.
            setEditMode(null);
            return;
        }

        // Snapshot pre-mutation values per affected id for rollback.
        const snapshot = new Map<string, boolean>();
        for (const id of toAdd)    snapshot.set(id, false);
        for (const id of toRemove) snapshot.set(id, true);

        // NO MediaStatusStore publish here: this flips only `inWatchList`
        // (/api/movies/watchlist/sync touches nothing else), while
        // TLibraryStatus models the Nest/Wishlist bucket, which does not
        // change. A derived status would falsely tell other surfaces that a
        // watched Nest item left the Nest.

        // Optimistic flip in both stores.
        setLocalMedia(prev => prev.map(m => {
            if (snapshot.has(m.id)) {
                const target = !snapshot.get(m.id)!;
                return { ...m, inWatchList: target };
            }
            return m;
        }));
        setDetailsCache(prev => {
            let next = prev;
            snapshot.forEach((wasInWatchList, id) => {
                if (!next.has(id)) return;
                if (next === prev) next = new Map(prev);
                next.set(id, { ...next.get(id)!, inWatchList: !wasInWatchList });
            });
            return next;
        });

        // Exit edit mode immediately so the user can keep working while the
        // request flies. Failure path below restores both stores.
        setEditMode(null);
        setPendingBulkOps(c => c + 1);

        try {
            const res = await fetch('/api/movies/watchlist/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    inWishList: mode === 'wishlist',
                    add:        toAdd,
                    remove:     toRemove,
                }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const { added, removed } = await res.json() as { added: number; removed: number };
            toast({
                title: 'Watchlist updated',
                description: `+${added} added, −${removed} removed.`,
            });
            // Only after a SUCCESSFUL persist: this client fetch does not
            // invalidate the cached /nest + /wishlist RSC snapshot, so a later
            // browser Back would restore the old inWatchList and the reseed
            // effect would copy it into localMedia. router.refresh() updates
            // the cached entry in place.
            router.refresh();
        } catch (error) {
            console.error('Bulk watchlist sync failed:', error);
            // Roll back both stores to snapshotted values.
            setLocalMedia(prev => prev.map(m =>
                snapshot.has(m.id) ? { ...m, inWatchList: snapshot.get(m.id)! } : m,
            ));
            setDetailsCache(prev => {
                let next = prev;
                snapshot.forEach((wasInWatchList, id) => {
                    if (!next.has(id)) return;
                    if (next === prev) next = new Map(prev);
                    next.set(id, { ...next.get(id)!, inWatchList: wasInWatchList });
                });
                return next;
            });
            // No store rollback — see the no-publish note above; the
            // watchlist marker toggle never published a bucket-status
            // change, so there is nothing to roll back in the store.
            toast({
                variant: 'destructive',
                title: 'Save failed',
                description: 'Please try again.',
            });
        } finally {
            setPendingBulkOps(c => c - 1);
        }
    }

    async function handleDelete(id: string) {
        const removed = localMedia.find(m => m.id === id);
        if (!removed) return;

        const cachedDetails = detailsCache.get(id);
        const nextSelected = neighbourWithout(id, new Set([id]));
        const view = beginOperation();
        setLocalMedia(prev => prev.filter(m => m.id !== id));
        setDetailsCache(prev => {
            if (!prev.has(id)) return prev;
            const next = new Map(prev);
            next.delete(id);
            return next;
        });
        openTitle(nextSelected);
        // Removed from the library entirely.
        publishStatus(id, STATUS_NONE);
        toast({ title: 'Deleted', description: `"${removed.title}" removed from your ${mode === 'nest' ? 'Nest' : 'Planned list'}.` });

        try {
            const res = await fetch(`/api/movies/${id}`, { method: 'DELETE' });
            if (!res.ok) throw new Error();
            // Only after a SUCCESSFUL delete: the cached /nest + /wishlist RSC
            // snapshot still holds the row, so a later browser Back would let
            // the reseed effect re-add it. router.refresh() updates the cached
            // entry in place. A failure rolls back below and does NOT refresh.
            router.refresh();
        } catch {
            setLocalMedia(prev => {
                // A refresh that came first may have brought it back.
                if (prev.some(m => m.id === id)) return prev;
                const idx = localMedia.findIndex(m => m.id === id);
                const next = [...prev];
                next.splice(idx, 0, removed);
                return next;
            });
            if (cachedDetails) {
                setDetailsCache(prev => {
                    if (prev.has(id)) return prev;
                    const next = new Map(prev);
                    next.set(id, cachedDetails);
                    return next;
                });
            }
            view.putBack();
            // Rollback — restore the pre-delete bucket status app-wide.
            publishStatus(id, STATUS_THIS_BUCKET);
            toast({ variant: 'destructive', title: 'Failed to delete', description: 'Please try again.' });
        }
    }

    // Returns true on a successful move, false on no-op / failure; MediaList's
    // move-confirm dialog uses it to close or re-enable its controls. Edit
    // mode (which mounts the dialog) is cleared only on success, so the dialog
    // stays open with its spinner for the whole request; on failure it stays
    // 'move' so the user keeps the selection and can retry.
    async function handleBulkMove(): Promise<boolean> {
        if (editMode !== 'move' || selectedIds.size === 0) {
            setEditMode(null);
            return false;
        }
        const ids = Array.from(selectedIds);
        const snapshot = localMedia.filter(m => selectedIds.has(m.id));

        // Snapshot detail-cache entries too — we drop them on optimistic
        // remove, then put them back on rollback so a re-select after error
        // doesn't refetch unnecessarily.
        const cachedDetails = new Map<string, MovieFromSearch>();
        for (const m of snapshot) {
            const d = detailsCache.get(m.id);
            if (d) cachedDetails.set(m.id, d);
        }

        const view = beginOperation();

        setLocalMedia(prev => prev.filter(m => !selectedIds.has(m.id)));
        setDetailsCache(prev => {
            let next = prev;
            for (const id of ids) {
                if (!next.has(id)) continue;
                if (next === prev) next = new Map(prev);
                next.delete(id);
            }
            return next;
        });
        if (selectedId !== null && selectedIds.has(selectedId)) {
            replaceOpen(selectedId, neighbourWithout(selectedId, selectedIds));
        }
        // Edit mode is NOT cleared here, so the confirmation dialog stays
        // open with its spinner while the request is in flight (see above).
        setPendingBulkOps(c => c + 1);
        // Every selected item moved to the OTHER bucket. One setStatus per
        // item; React batches the downstream setState calls.
        for (const id of ids) publishStatus(id, STATUS_OTHER_BUCKET);

        const dest = mode === 'wishlist' ? 'Nest' : 'Planned';

        try {
            const res = await fetch('/api/movies/move/bulk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    fromWishList: mode === 'wishlist',
                    ids,
                }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const { moved } = await res.json() as { moved: number };
            // Refresh route cache after bucket membership changes so browser
            // Back cannot restore stale Nest/Wishlist snapshots.
            router.refresh();
            // Success — now collapse edit mode, which unmounts the
            // confirmation dialog (its open/spinner state lives there).
            setEditMode(null);
            toast({
                title: `Moved to ${dest}`,
                description: `${moved} item${moved === 1 ? '' : 's'} moved.`,
            });
            return true;
        } catch (error) {
            console.error('Bulk move failed:', error);
            // Every row goes back to its own place: titles of equal rating are
            // listed in the order of localMedia, so another place there could
            // be another page.
            setLocalMedia(prev => {
                const next = [...prev];
                localMedia.forEach((m, i) => {
                    if (selectedIds.has(m.id) && !prev.some(p => p.id === m.id)) {
                        next.splice(Math.min(i, next.length), 0, m);
                    }
                });
                return next;
            });
            setDetailsCache(prev => {
                let next = prev;
                cachedDetails.forEach((v, k) => {
                    if (next === prev) next = new Map(prev);
                    next.set(k, v);
                });
                return next;
            });
            view.putBack();
            // Rollback — restore the pre-move bucket status for each id.
            for (const id of ids) publishStatus(id, STATUS_THIS_BUCKET);
            toast({
                variant: 'destructive',
                title: `Failed to move to ${dest}`,
                description: 'Please try again.',
            });
            // Edit mode stays 'move' (not cleared) so the dialog re-enables
            // its controls and the user keeps the selection to retry.
            return false;
        } finally {
            setPendingBulkOps(c => c - 1);
        }
    }

    // Multi-select edit mode. Both flavours share the UI (checkboxes in
    // MediaList, frozen right pane, Esc handler, ArrowKeys) but differ in
    // tick semantics:
    //   'watchlist': draft Watchlist membership, starting from inWatchList;
    //                Save applies the diff atomically.
    //   'move':      "include in move", empty at first; Apply moves the ticked
    //                rows to the other bucket and they leave the list.
    //   null:        no edit mode.
    // Not persisted to sessionStorage: each page mount starts without it.
    type EditModeKind = 'watchlist' | 'move' | null;
    const [editMode, setEditModeState] = useState<EditModeKind>(null);
    // The ticks the user has set or taken off in this mode, and no others.
    const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
    // The marks are read from the titles as they are now, never copied on
    // entering the mode: a title that comes back meanwhile (Undo, a refused
    // delete) must not look unticked, or Save would take its mark off.
    const selectedIds = useMemo(() => new Set(
        editMode === 'watchlist'
            ? localMedia.filter(m => ticks.get(m.id) ?? m.inWatchList).map(m => m.id)
            : Array.from(ticks.keys()).filter(id => ticks.get(id))
    ), [editMode, localMedia, ticks]);

    // In-flight bulk watchlist / move requests. Bulk handlers leave edit mode
    // at once and send the request in the background; this lock keeps the
    // right pane's single-row actions from racing the unacknowledged bulk
    // update. A counter, not a boolean, so the first of two concurrent bulks
    // to finish doesn't unlock while the second is in flight.
    const [pendingBulkOps, setPendingBulkOps] = useState(0);

    function setEditMode(next: EditModeKind) {
        if (next !== null) {
            // The view is frozen from here on, also for an operation that is
            // refused later.
            userStepsRef.current.selection++;
            userStepsRef.current.position++;
        }
        setTicks(new Map());
        setEditModeState(next);
    }

    function tickMany(ids: string[], ticked: boolean) {
        setTicks(prev => {
            const next = new Map(prev);
            ids.forEach(id => next.set(id, ticked));
            return next;
        });
    }

    // Draft vs current Watchlist: `toAdd` are ticked but not in the Watchlist,
    // `toRemove` are in the Watchlist but unticked.
    const editDiff = useMemo(() => {
        if (editMode !== 'watchlist') return { toAdd: [] as string[], toRemove: [] as string[] };
        const toAdd: string[] = [];
        const toRemove: string[] = [];
        for (const m of localMedia) {
            const ticked = selectedIds.has(m.id);
            if (ticked && !m.inWatchList) toAdd.push(m.id);
            else if (!ticked && m.inWatchList) toRemove.push(m.id);
        }
        return { toAdd, toRemove };
    }, [editMode, localMedia, selectedIds]);

    // Esc exits whichever edit mode is active (and clears selection via
    // setEditMode). Skip when focus is in an input/textarea — Esc there
    // should clear the field, not interfere with editing.
    useEffect(() => {
        if (editMode === null) return;
        const onKey = (e: KeyboardEvent) => {
            // A dialog takes Esc for itself - also to refuse it while a move
            // is on its way.
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
            setEditMode(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // setEditMode is re-created every render; listing it would re-attach
        // the listener each time. The Esc path passes `null`, which never
        // reads localMedia, so a stale closure is harmless.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editMode]);

    const [searchTerm, setSearchTerm] = useState("");
    const [selectedFilter, setSelectedFilter] = useState<FilterType>("all");
    const [recentWindow, setRecentWindow] = useState<RecentWindow>("24h");
    const [directorFilter, setDirectorFilter] = useState<string | null>(null);
    const [starsFilter, setStarsFilter] = useState<string | null>(null);
    const [genreFilter, setGenreFilter] = useState<string | null>(null);
    const [yearFilter, setYearFilter] = useState<number | null>(null);
    const [franchiseFilter, setFranchiseFilter] = useState<number | null>(null);
    const [pickerMode, setPickerMode] = useState<PickerMode>("watchlist");

    // The view - open title, position, sort, filters, search and the mode of
    // Random Pick - persists in sessionStorage, so it survives leaving /nest or
    // /wishlist within the tab.
    // Restored in an effect (not a lazy useState init) so SSR and the first
    // client render match, and in a layout effect so nothing else is painted
    // first; until then the right pane is an empty frame.
    // Stale filter values are auto-cleared by the effects below.
    const STORAGE_KEY = `dashboard:${mode}`;
    useLayoutEffect(() => {
        try {
            const raw = sessionStorage.getItem(STORAGE_KEY);
            if (raw) {
                const saved = JSON.parse(raw) as {
                    selectedId?: string | null;
                    position?: ListPosition;
                    sortAsc?: boolean;
                    selectedFilter?: FilterType;
                    recentWindow?: RecentWindow;
                    directorFilter?: string | null;
                    starsFilter?: string | null;
                    genreFilter?: string | null;
                    yearFilter?: number | null;
                    franchiseFilter?: number | null;
                    searchTerm?: string;
                    pickerMode?: PickerMode;
                };
                // Null too: the user left with nothing open. A title that has
                // left the library since is replaced by its neighbour, as if
                // it had left just now.
                if (saved.selectedId === null || typeof saved.selectedId === 'string') {
                    awaitingTitlesRef.current = 'saved';
                    setSelectedId(saved.selectedId);
                }
                if (
                    Number.isInteger(saved.position?.index) &&
                    (saved.position?.id === null || typeof saved.position?.id === 'string')
                ) {
                    setPosition(saved.position);
                }
                if (typeof saved.sortAsc === 'boolean') setSortAsc(saved.sortAsc);
                const validFilters: FilterType[] = ['all', 'movies', 'series', 'watchlist', 'watched', 'recent'];
                if (saved.selectedFilter && validFilters.includes(saved.selectedFilter)) {
                    setSelectedFilter(saved.selectedFilter);
                }
                const validWindows: RecentWindow[] = ['24h', '7d', '30d'];
                if (saved.recentWindow && validWindows.includes(saved.recentWindow)) {
                    setRecentWindow(saved.recentWindow);
                }
                if (typeof saved.directorFilter === 'string')  setDirectorFilter(saved.directorFilter);
                if (typeof saved.starsFilter === 'string')     setStarsFilter(saved.starsFilter);
                if (typeof saved.genreFilter === 'string')     setGenreFilter(saved.genreFilter);
                if (typeof saved.yearFilter === 'number')      setYearFilter(saved.yearFilter);
                if (typeof saved.franchiseFilter === 'number') setFranchiseFilter(saved.franchiseFilter);
                if (typeof saved.searchTerm === 'string')     setSearchTerm(saved.searchTerm);
                if (saved.pickerMode === 'watchlist' || saved.pickerMode === 'filtered') setPickerMode(saved.pickerMode);
            }
        } catch {
            // ignore parse / quota errors
        }
        setHasHydrated(true);
        // Run once on mount. STORAGE_KEY is stable for the page lifetime.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const recentWindowMs: Record<RecentWindow, number> = {
        '24h': 86_400_000,
        '7d':  604_800_000,
        '30d': 2_592_000_000,
    };

    // Base: type filter only
    const typeFilteredMedia = useMemo(() => {
        switch (selectedFilter) {
            case "movies":    return localMedia.filter((m) => resolveType(m) === "movie");
            case "series":    return localMedia.filter((m) => resolveType(m) === "series");
            case "watchlist": return localMedia.filter((m) => m.inWatchList);
            case "watched":   return localMedia.filter((m) => !m.inWatchList);
            case "recent": {
                // Must mirror `CountersBar.countRecent` exactly, or the badge
                // count and the list disagree. Reads `bucketEnteredAt`, falling
                // back to `createdAt` for older rows. `||` not `??`: the slim
                // mapper serializes a null `bucketEnteredAt` as ''.
                const cutoff = Date.now() - recentWindowMs[recentWindow];
                return localMedia.filter((m) => {
                    const ts = m.bucketEnteredAt || m.createdAt;
                    if (!ts) return false;
                    return new Date(ts).getTime() >= cutoff;
                });
            }
            case "all":
            default:          return localMedia;
        }
        // recentWindowMs is a stable literal; recentWindow is the real input.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [localMedia, selectedFilter, recentWindow]);

    // Each available list = typeFiltered + all OTHER active filters
    const availablePersons = useMemo(() => {
        const base = applyFilters(typeFilteredMedia, { stars: starsFilter, genre: genreFilter, year: yearFilter, franchise: franchiseFilter });
        const set = new Set<string>();
        for (const item of base) getAttributedPersons(item).forEach((p) => set.add(p));
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [typeFilteredMedia, starsFilter, genreFilter, yearFilter, franchiseFilter]);

    const availableStars = useMemo(() => {
        const base = applyFilters(typeFilteredMedia, { director: directorFilter, genre: genreFilter, year: yearFilter, franchise: franchiseFilter });
        const set = new Set<string>();
        for (const item of base) getStars(item).forEach((s) => set.add(s));
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [typeFilteredMedia, directorFilter, genreFilter, yearFilter, franchiseFilter]);

    const availableGenres = useMemo(() => {
        const base = applyFilters(typeFilteredMedia, { director: directorFilter, stars: starsFilter, year: yearFilter, franchise: franchiseFilter });
        const set = new Set<string>();
        for (const item of base) getGenres(item).forEach((g) => set.add(g));
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [typeFilteredMedia, directorFilter, starsFilter, yearFilter, franchiseFilter]);

    const availableYears = useMemo(() => {
        const base = applyFilters(typeFilteredMedia, { director: directorFilter, stars: starsFilter, genre: genreFilter, franchise: franchiseFilter });
        const set = new Set<number>();
        for (const item of base) getYears(item).forEach((y) => set.add(y));
        return Array.from(set).sort((a, b) => b - a);
    }, [typeFilteredMedia, directorFilter, starsFilter, genreFilter, franchiseFilter]);

    // Franchises keyed by collection id, named without TMDb's " Collection"
    // suffix and sorted by name, like the /franchises sidebar. Same visibility
    // rule as there: only collections with >= 2 released parts (1 released +
    // 1 announced stays hidden). `releasedPartsCount` comes from
    // `attachFranchiseReleasedCounts` server-side; undefined counts as 0, so a
    // collection not cached yet drops out until the next page render.
    const availableFranchises = useMemo(() => {
        const base = applyFilters(typeFilteredMedia, { director: directorFilter, stars: starsFilter, genre: genreFilter, year: yearFilter });
        const map = new Map<number, string>();
        for (const item of base) {
            const c = item.collectionJson;
            if (!c) continue;
            if ((c.releasedPartsCount ?? 0) < 2) continue;
            if (!map.has(c.id)) {
                map.set(c.id, stripCollectionSuffix(c.name));
            }
        }
        return Array.from(map.entries())
            .map(([id, name]) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }, [typeFilteredMedia, directorFilter, starsFilter, genreFilter, yearFilter]);

    // Final result: all filters applied
    const filteredMedia = useMemo(() => {
        return applyFilters(typeFilteredMedia, { director: directorFilter, stars: starsFilter, genre: genreFilter, year: yearFilter, franchise: franchiseFilter });
    }, [typeFilteredMedia, directorFilter, starsFilter, genreFilter, yearFilter, franchiseFilter]);

    // filteredMedia + title search: what the list shows. matchesSearch ignores
    // diacritics and case ("Leon" finds "Léon").
    //
    // TEMP: no debounce (checking whether the debounce itself caused input
    // lag). Re-introduce useDebouncedValue if profiling shows matchesSearch
    // is the hot path on large libraries.
    const searchFilteredMedia = useMemo(() => {
        if (!searchTerm.trim()) return filteredMedia;
        return filteredMedia.filter((m) =>
            matchesSearch(m.title, searchTerm) ||
            matchesSearch(m.genre, searchTerm)
        );
    }, [filteredMedia, searchTerm]);

    // The list as it is shown: every filter and the search applied, by rating.
    // The one order for the page, the neighbour of a title and the first row.
    const listedMedia = useMemo(
        () => orderByRating(searchFilteredMedia, sortAsc),
        [searchFilteredMedia, sortAsc],
    );

    const { index: listIndex, page, totalPages } = resolvePosition(listedMedia, position, pageSize);

    // Remember the row of the followed title, so the list stays there when the
    // title drops out of it. Set while rendering (React re-renders at once,
    // before anything is painted), not in an effect.
    if (position.id !== null && listIndex !== position.index && listedMedia[listIndex]?.id === position.id) {
        setPosition({ index: listIndex, id: position.id });
    }

    const isLibraryEmpty = localMedia.length === 0;

    // The open title against the library. The first titles are met as
    // `awaitingTitlesRef` says. Later a title can leave from outside too: in a
    // DeepDive window, in another tab (a server refresh). The list as it was
    // before says which one is its neighbour.
    const listedBeforeRef = useRef(listedMedia);
    useLayoutEffect(() => {
        const before = listedBeforeRef.current;
        listedBeforeRef.current = listedMedia;
        if (!hasHydrated) return;
        if (isLibraryEmpty) {
            if (awaitingTitlesRef.current !== null) return;
            awaitingTitlesRef.current = 'first';
            if (selectedId !== null) replaceOpen(selectedId, null);
            return;
        }
        if (isOpenTitleAwaited) return;
        if (awaitingTitlesRef.current !== null) {
            const opensFirst = awaitingTitlesRef.current === 'first' && selectedId === null;
            awaitingTitlesRef.current = null;
            if (opensFirst) {
                // Not during a search, as ever.
                const first = searchTerm ? null : listedMedia[0]?.id ?? null;
                setSelectedId(first);
                setPosition({ index: 0, id: first });
                return;
            }
        }
        if (selectedId === null || isOpenTitleHere) return;
        replaceOpen(selectedId, neighbourOf(selectedId, before, listedMedia, listIndex));
    }, [hasHydrated, isLibraryEmpty, selectedId, isOpenTitleHere, isOpenTitleAwaited, localMedia, listedMedia, listIndex, searchTerm, replaceOpen]);

    useEffect(() => {
        if (!hasHydrated) return;
        // The sort and the filters are the user's with or without titles. The
        // selection and the position are not: without titles they are saved
        // as they were restored, or left out.
        const shown = isLibraryEmpty
            ? awaitingTitlesRef.current === 'saved' ? { selectedId, position } : {}
            : { selectedId, position: { index: listIndex, id: position.id } };
        try {
            sessionStorage.setItem(
                STORAGE_KEY,
                JSON.stringify({
                    ...shown,
                    sortAsc,
                    selectedFilter,
                    recentWindow,
                    directorFilter,
                    starsFilter,
                    genreFilter,
                    yearFilter,
                    franchiseFilter,
                    searchTerm,
                    pickerMode,
                }),
            );
        } catch {
            // ignore quota errors
        }
    }, [hasHydrated, isLibraryEmpty, selectedId, listIndex, position, sortAsc, selectedFilter, recentWindow, directorFilter, starsFilter, genreFilter, yearFilter, franchiseFilter, searchTerm, pickerMode, STORAGE_KEY]);

    // Auto-clear filter if its value is no longer in available options. An
    // empty library offers none, which says nothing about the filters.
    useEffect(() => {
        if (isLibraryEmpty) return;
        if (directorFilter && !availablePersons.includes(directorFilter)) setDirectorFilter(null);
    }, [isLibraryEmpty, availablePersons, directorFilter]);

    useEffect(() => {
        if (isLibraryEmpty) return;
        if (starsFilter && !availableStars.includes(starsFilter)) setStarsFilter(null);
    }, [isLibraryEmpty, availableStars, starsFilter]);

    useEffect(() => {
        if (isLibraryEmpty) return;
        if (genreFilter && !availableGenres.includes(genreFilter)) setGenreFilter(null);
    }, [isLibraryEmpty, availableGenres, genreFilter]);

    useEffect(() => {
        if (isLibraryEmpty) return;
        if (yearFilter && !availableYears.includes(yearFilter)) setYearFilter(null);
    }, [isLibraryEmpty, availableYears, yearFilter]);

    useEffect(() => {
        if (isLibraryEmpty) return;
        if (franchiseFilter != null && !availableFranchises.some((f) => f.id === franchiseFilter)) {
            setFranchiseFilter(null);
        }
    }, [isLibraryEmpty, availableFranchises, franchiseFilter]);

    // A cleared search and another order open the first title of the list. Not
    // during a search, where only a title the user clicks is open, and not in
    // an edit mode, where the rows are there to be ticked.
    function startOverWithFirst(term: string, asc: boolean) {
        const opensFirst = !term && editMode === null;
        startOver(opensFirst ? orderByRating(filteredMedia, asc)[0]?.id ?? null : null);
    }

    function handleSearchChange(term: string) {
        if (term === searchTerm) return;
        setSearchTerm(term);
        startOverWithFirst(term, sortAsc);
    }

    function handleSortChange(asc: boolean) {
        setSortAsc(asc);
        startOverWithFirst(searchTerm, asc);
    }

    // The cached full entry wins over the slim list entry; while details load,
    // the slim one (title, year, rating) keeps the right pane from going empty.
    const selectedItem = selectedId
        ? detailsCache.get(selectedId) ?? localMedia.find((item) => item.id === selectedId) ?? null
        : null;

    return (
        <div className="flex-1 min-h-0 flex flex-col">
            <CountersBar
                media={localMedia}
                onUpdate={handleUpdate}
                filteredMedia={searchFilteredMedia}
                selectedFilter={selectedFilter}
                onFilterChange={(newFilter) => {
                    setSelectedFilter(newFilter);
                    setDirectorFilter(null);
                    setStarsFilter(null);
                    setGenreFilter(null);
                    setYearFilter(null);
                    setFranchiseFilter(null);
                    startOver(null);
                }}
                recentWindow={recentWindow}
                onRecentWindowChange={(w) => {
                    setRecentWindow(w);
                    // Entering "recent" from a different filter — clear
                    // sub-filters like onFilterChange does. When already in
                    // recent, keep them (user is just narrowing the window).
                    if (selectedFilter !== 'recent') {
                        setSelectedFilter('recent');
                        setDirectorFilter(null);
                        setStarsFilter(null);
                        setGenreFilter(null);
                        setYearFilter(null);
                        setFranchiseFilter(null);
                    }
                    startOver(null);
                }}
                onPick={pickTitle}
                pickerMode={pickerMode}
                onPickerModeChange={setPickerMode}

                availablePersons={availablePersons}
                directorFilter={directorFilter}
                onDirectorFilterChange={(person) => {
                    setDirectorFilter(person);
                    startOver(null);
                }}
                availableStars={availableStars}
                starsFilter={starsFilter}
                onStarsFilterChange={(star) => {
                    setStarsFilter(star);
                    startOver(null);
                }}
                availableGenres={availableGenres}
                genreFilter={genreFilter}
                onGenreFilterChange={(genre) => {
                    setGenreFilter(genre);
                    startOver(null);
                }}
                availableYears={availableYears}
                yearFilter={yearFilter}
                onYearFilterChange={(year) => {
                    setYearFilter(year);
                    startOver(null);
                }}
                availableFranchises={availableFranchises}
                franchiseFilter={franchiseFilter}
                onFranchiseFilterChange={(id) => {
                    setFranchiseFilter(id);
                    startOver(null);
                }}
                onResetAllFilters={() => {
                    setSelectedFilter("all");
                    setRecentWindow("24h");
                    setDirectorFilter(null);
                    setStarsFilter(null);
                    setGenreFilter(null);
                    setYearFilter(null);
                    setFranchiseFilter(null);
                    startOver(null);
                    setSearchTerm("");
                }}
            />
            <div className={LIST_COLUMNS}>
                <div>
                    <MediaList
                        mode={mode}
                        media={listedMedia}
                        filterCount={filteredMedia.length}
                        totalCount={localMedia.length}
                        selectedId={selectedId}
                        onSelect={chooseTitle}
                        page={page}
                        totalPages={totalPages}
                        onPageChange={turnPage}
                        pageSize={pageSize}
                        isPageSizeMeasured={measuredPageSize !== null}
                        onPageSizeChange={setMeasuredPageSize}
                        searchTerm={searchTerm}
                        onSearchChange={handleSearchChange}
                        sortAsc={sortAsc}
                        onSortChange={handleSortChange}
                        editMode={editMode}
                        selectedIds={selectedIds}
                        onToggleId={(id) => tickMany([id], !selectedIds.has(id))}
                        onSelectMany={(ids) => tickMany(ids, true)}
                        onUnselectMany={(ids) => tickMany(ids, false)}
                        addCount={editDiff.toAdd.length}
                        removeCount={editDiff.toRemove.length}
                        moveCount={selectedIds.size}
                        onEditModeChange={setEditMode}
                        onSave={() => void handleSaveWatchlistDraft()}
                        onBulkMove={handleBulkMove}
                    />
                </div>
                {/* `relative rounded-2xl`: the box and the corners of the pane, for
                    the effect of a Random Pick over it. */}
                <div className="relative rounded-2xl">
                    {hasHydrated && !isOpenTitleAwaited ? (
                        <MediaDetails item={selectedItem} mode={mode} isLibraryEmpty={isLibraryEmpty} onDelete={(id) => void handleDelete(id)} onUpdate={handleUpdate} onMove={(id, toWishlist) => void handleMove(id, toWishlist)} editMode={editMode !== null || pendingBulkOps > 0} />
                    ) : (
                        <div className="h-full bg-indigo-100/80 dark:bg-zinc-900/40 backdrop-blur-sm rounded-2xl border border-gray-200 dark:border-zinc-800/50" />
                    )}
                    {pickEffect > 0 && (
                        <VhsOverlay
                            key={pickEffect}
                            contained
                            onComplete={() => setPickEffect(n => (n === pickEffect ? 0 : n))}
                        />
                    )}
                </div>
            </div>
        </div>
    );
}
