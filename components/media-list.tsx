'use client';

import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { ChevronLeft, ChevronRight, Check, X, Heart, PackagePlus, ArrowRight, Loader2, Search, Star, ListChecks, ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MovieFromSearch } from "@/types/movie";
import { motion, AnimatePresence, MotionConfig } from "framer-motion";
import { rowsThatFit } from "@/lib/list-position";
import { LIST_PANE, LIST_SEARCH_FIELD, LIST_SEARCH_INPUT, LIST_SEARCH_COUNT, LIST_ICON_BUTTON, LIST_ROW, LIST_ROW_OPEN, LIST_ROW_HOVER, LIST_PAGES, LIST_PAGE_INPUT } from "@/lib/list-styles";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

// A few rows removed or put back while the rows that stay keep their order:
// a delete, a move to the other list, Undo. Only such a change animates.
function isSmallChange(prev: string[], next: string[]): boolean {
    const nextSet = new Set(next);
    const prevSet = new Set(prev);
    const keptPrev = prev.filter((id) => nextSet.has(id));
    const keptNext = next.filter((id) => prevSet.has(id));
    if (keptPrev.length === 0 || keptPrev.join("|") !== keptNext.join("|")) return false;
    const changed = (prev.length - keptPrev.length) + (next.length - keptNext.length);
    return changed > 0 && changed <= 4;
}

// A row that leaves: fades out (and stops taking clicks) when the change is
// animated, goes at once otherwise.
//
// Every value set here needs its way back in the row's `animate`. A row can
// return before its exit has finished (a filter set and taken back at once),
// and it is then the same element. For a value that
// `animate` does not name, framer-motion restores what it once read from the
// computed style - and that is `pointer-events: none` while a Radix Select
// or menu is closing, because it keeps that on `body`. The row then stayed
// visible but dead to clicks until the page was reloaded.
const ROW_VARIANTS = {
    exit: (animate: boolean) => animate
        ? { opacity: 0, x: -16, pointerEvents: "none" as const, transition: { duration: 0.2, ease: "easeIn" as const } }
        : { opacity: 0, pointerEvents: "none" as const, transition: { duration: 0 } },
};

// Rows fade in one after another. The wave takes no longer on a tall screen,
// where a page has more of them.
const ROW_DELAY_S = 0.018;
const ROW_WAVE_S  = 0.43;

// The padding above and below a row in pixels, as in its class `py-[4.5px]`.
const ROW_PADDING_PX = 4.5;

// How many rows the box of the list has room for; null when it cannot be read
// (the list is hidden, or empty). Read from the box and the styles, none of
// which the number of rows changes - so measuring again gives the same answer.
// A title of two lines makes its page a little higher than the box.
//
// The edit mode has a bar above the box and lower rows, which make up for it.
// Both are left out of account: entering it must not move the rows the user is
// about to tick.
function readRowsThatFit(box: HTMLElement, editBar: HTMLElement | null): number | null {
    const list = box.querySelector('ul');
    const row  = list?.querySelector('li');
    if (!list || !row) return null;
    const height     = parseFloat(getComputedStyle(box).height);
    const lineHeight = parseFloat(getComputedStyle(row).lineHeight);
    if (Number.isNaN(height) || Number.isNaN(lineHeight)) return null;
    const bar       = editBar && getComputedStyle(editBar);
    const barHeight = bar ? parseFloat(bar.height) + (parseFloat(bar.marginBottom) || 0) : 0;
    return rowsThatFit(
        height + barHeight,
        lineHeight + 2 * ROW_PADDING_PX,
        parseFloat(getComputedStyle(list).rowGap) || 0,
    );
}

// Yield so a pending state change (e.g. the bulk-move "Moving N items…"
// state) actually PAINTS before heavy synchronous work on the same tick: the
// browser paints only after the task yields, and two rAFs get past the next
// paint.
function waitForNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}


interface MediaListProps {
    mode: 'nest' | 'wishlist';
    // The whole list as it is shown: filters and search applied, in order.
    // This component only cuts the page out of it.
    media: MovieFromSearch[];
    // How many titles pass the filters, before the search.
    filterCount: number;
    // Full unfiltered library size (Nest or Wishlist depending on mode): the
    // denominator for the "Showing X / Y" indicator so the user can see how
    // much the filters trimmed.
    totalCount: number;
    selectedId: string | null;
    // Opens a title; the list goes to its page.
    onSelect: (id: string) => void;
    page: number;
    totalPages: number;
    onPageChange: (page: number) => void;
    pageSize: number;
    // False until the first `onPageSizeChange`: the server cannot measure.
    isPageSizeMeasured: boolean;
    // How many rows there is room for: before the first paint, then whenever
    // it changes.
    onPageSizeChange: (pageSize: number) => void;
    searchTerm: string;
    onSearchChange: (term: string) => void;
    sortAsc: boolean;
    onSortChange: (asc: boolean) => void;
    // Multi-select edit mode. While non-null, a row click toggles the row in
    // `selectedIds` instead of changing `selectedId`, and a mark replaces the
    // rating. The arrow keys move a cursor over the rows instead of opening
    // titles.
    //   'watchlist': ticks are Watchlist membership ("In Watchlist: X / Y")
    //   'move':      ticks are the titles to move ("Selected: X / Y")
    editMode: 'watchlist' | 'move' | null;
    selectedIds: Set<string>;
    onToggleId: (id: string) => void;
    onSelectMany: (ids: string[]) => void;
    onUnselectMany: (ids: string[]) => void;
    addCount: number;
    removeCount: number;
    moveCount: number;
    onEditModeChange: (next: 'watchlist' | 'move' | null) => void;
    onSave: () => void;
    // Returns true on success (dialog closes), false on no-op / failure
    // (dialog re-enables its controls). Async so the confirmation dialog can
    // show an in-flight spinner for the whole request — see the bulk-move
    // AlertDialog below.
    onBulkMove: () => Promise<boolean>;
}

export function MediaList({
                              mode,
                              media,
                              filterCount,
                              totalCount,
                              selectedId,
                              onSelect,
                              page,
                              totalPages,
                              onPageChange,
                              pageSize,
                              isPageSizeMeasured,
                              onPageSizeChange,
                              searchTerm,
                              onSearchChange,
                              sortAsc,
                              onSortChange,
                              editMode,
                              selectedIds,
                              onToggleId,
                              onSelectMany,
                              onUnselectMany,
                              addCount,
                              removeCount,
                              moveCount,
                              onEditModeChange,
                              onSave,
                              onBulkMove,
                          }: MediaListProps) {
    const [isSorting, setIsSorting] = useState(false);
    const [manualPage, setManualPage] = useState("");

    const boxRef     = useRef<HTMLDivElement>(null);
    const editBarRef = useRef<HTMLDivElement>(null);
    const hasRows    = media.length > 0;
    const isEditing  = editMode !== null;
    useLayoutEffect(() => {
        const box = boxRef.current;
        if (!box || !hasRows) return;
        let reported: number | null = null;
        const measure = () => {
            const rows = readRowsThatFit(box, editBarRef.current);
            if (rows === null || rows === reported) return;
            reported = rows;
            onPageSizeChange(rows);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(box);
        return () => observer.disconnect();
    }, [hasRows, isEditing, onPageSizeChange]);

    // Keyboard focus cursor for edit mode. Distinct from selectedId (right-pane
    // focus) and selectedIds (ticked rows). Set to null outside edit mode.
    // Stores a row id rather than an index so it survives sort/filter changes
    // gracefully — the keyboard handler resolves index from id at keypress.
    const [kbFocusId, setKbFocusId] = useState<string | null>(null);

    // Bulk-move confirmation dialog state. `moveDialogOpen` makes the
    // AlertDialog controlled so it can stay open while the request is in
    // flight (the default AlertDialogAction would auto-close on click).
    // `moving` is the in-flight flag: it drives the spinner, disables both
    // actions, and is the duplicate-submit guard.
    const [moveDialogOpen, setMoveDialogOpen] = useState(false);
    const [moving, setMoving] = useState(false);

    const startIndex = (page - 1) * pageSize;
    const paginatedMedia = media.slice(startIndex, startIndex + pageSize);

    // Rows glide into place only after a small change on the same page
    // (delete, move, Undo); a sort, a filter, a search or another page
    // replaces them as before. When the window makes room for more or fewer
    // of them, they are there or gone at once.
    const pageIds = paginatedMedia.map((m) => m.id);
    const pageKey = pageIds.join("|");
    const [shownPage, setShownPage] = useState({ key: pageKey, ids: pageIds, page, sortAsc, pageSize, isPageSizeMeasured, animate: false, isResized: false });
    if (shownPage.key !== pageKey || shownPage.page !== page || shownPage.sortAsc !== sortAsc || shownPage.pageSize !== pageSize || shownPage.isPageSizeMeasured !== isPageSizeMeasured) {
        const isResized = shownPage.isPageSizeMeasured && shownPage.pageSize !== pageSize;
        const animate = !isResized && shownPage.page === page && shownPage.sortAsc === sortAsc && isSmallChange(shownPage.ids, pageIds);
        setShownPage({ key: pageKey, ids: pageIds, page, sortAsc, pageSize, isPageSizeMeasured, animate, isResized });
    }
    const animateRows = shownPage.animate;
    const rowDelay = Math.min(ROW_DELAY_S, ROW_WAVE_S / paginatedMedia.length);

    // Turning pages leaves the open title open.
    const goToPage = (pageNumber: number) => {
        onPageChange(Math.max(1, Math.min(pageNumber, totalPages)));
        setManualPage("");
    };

    const handleManualPageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        if (value === "" || /^\d+$/.test(value)) {
            setManualPage(value);
        }
    };

    const handleManualPageSubmit = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter" && manualPage) {
            const pageNumber = parseInt(manualPage, 10);
            goToPage(pageNumber);
        }
    };

    const nextPage = () => {
        if (page < totalPages) {
            goToPage(page + 1);
        }
    };

    const prevPage = () => {
        if (page > 1) {
            goToPage(page - 1);
        }
    };

    const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
        onSearchChange(e.target.value.trimStart());
    };

    // Seed / clear the keyboard cursor when edit mode flips: on the right-pane
    // selection if still listed, else the first row. Reacts ONLY to editMode -
    // re-running on `media` would jump the cursor on every filter or sort.
    useEffect(() => {
        if (editMode === null) {
            setKbFocusId(null);
            // This component stays when the mode ends; the next one must not
            // find the dialog open.
            setMoveDialogOpen(false);
            return;
        }
        const initial = selectedId && media.some(m => m.id === selectedId)
            ? selectedId
            : (media[0]?.id ?? null);
        setKbFocusId(initial);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editMode]);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

            if (editMode !== null) {
                // ── Edit mode: cursor + Enter to toggle ─────────────────
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Enter') return;
                if (media.length === 0) return;

                if (e.key === 'Enter') {
                    if (kbFocusId) {
                        e.preventDefault();
                        onToggleId(kbFocusId);
                    }
                    return;
                }

                e.preventDefault();
                const currentIndex = kbFocusId ? media.findIndex(m => m.id === kbFocusId) : -1;
                let nextIndex: number;
                if (e.key === 'ArrowDown') {
                    nextIndex = currentIndex < 0 || currentIndex >= media.length - 1 ? 0 : currentIndex + 1;
                } else {
                    nextIndex = currentIndex <= 0 ? media.length - 1 : currentIndex - 1;
                }
                const nextPage = Math.floor(nextIndex / pageSize) + 1;
                if (nextPage !== page) onPageChange(nextPage);
                setKbFocusId(media[nextIndex].id);
                return;
            }

            // ── Normal mode: arrows change right-pane selection ─────────
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();

            const currentIndex = media.findIndex(m => m.id === selectedId);
            if (media.length === 0) return;

            let nextIndex: number;
            if (currentIndex === -1) {
                // The open title is not in the list, or none is open: enter
                // the page on screen from its edge.
                const firstOfPage = (page - 1) * pageSize;
                nextIndex = e.key === 'ArrowDown'
                    ? firstOfPage
                    : Math.min(firstOfPage + pageSize, media.length) - 1;
            } else if (e.key === 'ArrowDown') {
                nextIndex = currentIndex < media.length - 1 ? currentIndex + 1 : 0;
            } else {
                nextIndex = currentIndex > 0 ? currentIndex - 1 : media.length - 1;
            }

            onSelect(media[nextIndex].id);
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [editMode, kbFocusId, selectedId, media, page, pageSize, onSelect, onPageChange, onToggleId]);

    const clearSearch = () => onSearchChange("");

    const handleSort = () => {
        setIsSorting(true);
        onSortChange(!sortAsc);
        setTimeout(() => setIsSorting(false), 300);
    };

    // Edit-mode header acts on the *visible filtered list* (post search +
    // upstream filters), not just the current page. The user's mental model
    // is "what I see is what I act on" — pagination is just chunking.
    const visibleIds = media.map(m => m.id);

    // Bulk-move controls take the destination's colour: sky for Planned
    // (shown on /nest), green for Nest (shown on /wishlist).
    const bulkMoveTone = mode === 'nest'
        ? 'text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-400/10 border-sky-500 dark:border-sky-400'
        : 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-400/10 border-emerald-500 dark:border-emerald-400';
    const bulkMoveMarkTone = mode === 'nest'
        ? 'text-sky-600 dark:text-sky-400'
        : 'text-emerald-600 dark:text-emerald-400';

    return (
        <div className={LIST_PANE}>
            {/* The header: one row. The search field carries the count ("214
                in Nest", or "150 / 214 in Nest" when filters or the search
                trim it). Then the sort and the two bulk-edit entries as icon
                buttons named in their tooltips; in an edit mode they give way
                to the mode's own buttons (Save, or Move N) and an X that
                cancels. Actions sit here, next to the data they operate on. */}
            <div className="flex items-center gap-2 mb-2">
                <div className={LIST_SEARCH_FIELD}>
                    <Search className="w-4 h-4 shrink-0 text-gray-400 dark:text-zinc-500" aria-hidden />
                    <input
                        type="text"
                        placeholder="Search titles..."
                        aria-label="Search titles"
                        value={searchTerm}
                        onChange={handleSearch}
                        className={LIST_SEARCH_INPUT}
                    />
                    <span className={LIST_SEARCH_COUNT}>
                        <span className="font-bold text-indigo-700 dark:text-amber-300">{media.length}</span>
                        {media.length !== totalCount && (
                            <span className="text-gray-400 dark:text-zinc-500"> / {totalCount}</span>
                        )}
                        {' '}in {mode === 'nest' ? 'Nest' : 'Planned'}
                    </span>
                    {searchTerm && (
                        <button
                            type="button"
                            onClick={clearSearch}
                            aria-label="Clear the search"
                            title="Clear the search"
                            className="shrink-0 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    )}
                </div>

                <Button
                    variant="outline"
                    onClick={handleSort}
                    aria-label={sortAsc ? 'Sorted by rating, low first - sort high first' : 'Sorted by rating, high first - sort low first'}
                    title={sortAsc ? 'Rating, low first - click for high first' : 'Rating, high first - click for low first'}
                    className={`${LIST_ICON_BUTTON} text-gray-700 dark:text-zinc-200`}
                >
                    {sortAsc ? <ArrowUpNarrowWide className="w-4 h-4" /> : <ArrowDownWideNarrow className="w-4 h-4" />}
                </Button>

                {editMode === null && (
                    <>
                        <Button
                            variant="outline"
                            onClick={() => onEditModeChange('watchlist')}
                            disabled={filterCount === 0}
                            aria-label="Edit Watchlist"
                            title="Edit Watchlist - tick titles in or out of the Watchlist"
                            className={`${LIST_ICON_BUTTON} text-indigo-700 dark:text-amber-400`}
                        >
                            <ListChecks className="w-4 h-4" />
                        </Button>

                        <Button
                            variant="outline"
                            onClick={() => onEditModeChange('move')}
                            disabled={filterCount === 0}
                            aria-label="Move multiple"
                            title={`Move multiple - select several titles and move them to ${mode === 'nest' ? 'Planned' : 'Nest'}`}
                            className={`${LIST_ICON_BUTTON} ${bulkMoveMarkTone}`}
                        >
                            {/* Not "Move to Planned" / "Move to Nest": that is the
                                button under the poster, for the one open title.
                                This one only starts picking several. */}
                            {mode === 'nest' ? <Heart className="w-4 h-4" /> : <PackagePlus className="w-4 h-4" />}
                        </Button>
                    </>
                )}

                {editMode === 'watchlist' && (
                    <>
                        <AlertDialog>
                            <AlertDialogTrigger asChild>
                                <Button
                                    variant="outline"
                                    disabled={addCount === 0 && removeCount === 0}
                                    className="h-10 shrink-0 px-3 rounded-lg whitespace-nowrap bg-white dark:bg-zinc-800 text-indigo-700 dark:text-amber-400 hover:bg-gray-100 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700"
                                >
                                    <Check className="w-3.5 h-3.5 mr-1" />
                                    {addCount === 0 && removeCount === 0 ? 'No changes' : `Save (+${addCount} / −${removeCount})`}
                                </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700">
                                <AlertDialogHeader>
                                    <AlertDialogTitle className="text-indigo-700 dark:text-amber-400">Save Watchlist changes</AlertDialogTitle>
                                    <AlertDialogDescription className="text-gray-600 dark:text-zinc-400">
                                        <span className="block">
                                            <span className="font-semibold text-indigo-700 dark:text-amber-300">{addCount}</span>{' '}item{addCount === 1 ? '' : 's'} will be added to the Watchlist.
                                        </span>
                                        <span className="block mt-1">
                                            <span className="font-semibold text-indigo-700 dark:text-amber-300">{removeCount}</span>{' '}item{removeCount === 1 ? '' : 's'} will be removed from the Watchlist.
                                        </span>
                                        <span className="block mt-2 text-sm">Continue?</span>
                                    </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                    <AlertDialogCancel className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 hover:bg-gray-200 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700">Cancel</AlertDialogCancel>
                                    <AlertDialogAction onClick={onSave} disabled={addCount === 0 && removeCount === 0} className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-500">
                                        Continue
                                    </AlertDialogAction>
                                </AlertDialogFooter>
                            </AlertDialogContent>
                        </AlertDialog>

                        <Button
                            variant="outline"
                            onClick={() => onEditModeChange(null)}
                            aria-label="Cancel"
                            title="Cancel - leave without saving"
                            className={`${LIST_ICON_BUTTON} text-gray-700 dark:text-zinc-300`}
                        >
                            <X className="w-4 h-4" />
                        </Button>
                    </>
                )}

                {editMode === 'move' && (
                    <>
                        {/* Controlled: stays open with a spinner during the
                            request. Confirm is a plain Button (not
                            AlertDialogAction) to avoid Radix's auto-close; the
                            dialog closes only after a successful move, and
                            `onOpenChange` ignores close attempts while `moving`. */}
                        <AlertDialog
                            open={moveDialogOpen}
                            onOpenChange={(o) => { if (!moving) setMoveDialogOpen(o); }}
                        >
                            <AlertDialogTrigger asChild>
                                <Button
                                    variant="outline"
                                    disabled={moveCount === 0}
                                    className={`h-10 shrink-0 px-3 rounded-lg whitespace-nowrap bg-white dark:bg-zinc-800 ${bulkMoveTone}`}
                                >
                                    {mode === 'nest'
                                        ? <Heart className={`w-3.5 h-3.5 mr-1 ${moveCount > 0 ? 'fill-current' : ''}`} />
                                        : <PackagePlus className="w-3.5 h-3.5 mr-1" />}
                                    Move {moveCount} to {mode === 'nest' ? 'Planned' : 'Nest'}
                                </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent
                                className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700"
                                // Block Esc while the request is in flight - the
                                // only dismissal to guard, as AlertDialog does
                                // not close on an outside click.
                                onEscapeKeyDown={(e) => { if (moving) e.preventDefault(); }}
                            >
                                <AlertDialogHeader>
                                    <AlertDialogTitle className="text-indigo-700 dark:text-amber-400">
                                        Move {moveCount} item{moveCount === 1 ? '' : 's'} to {mode === 'nest' ? 'Planned' : 'Nest'}
                                    </AlertDialogTitle>
                                    <AlertDialogDescription className="text-gray-600 dark:text-zinc-400">
                                        {moving
                                            ? `Moving ${moveCount.toLocaleString()} item${moveCount === 1 ? '' : 's'}… This can take a moment for large selections.`
                                            : `Selected items will leave the ${mode === 'nest' ? 'Nest' : 'Planned'} page and appear on the ${mode === 'nest' ? 'Planned' : 'Nest'} page. They will also be added to the Watchlist.`}
                                    </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                    {/* Plain Button (not AlertDialogCancel) so
                                        we can fully control its disabled state
                                        without Radix closing the dialog. */}
                                    <Button
                                        variant="outline"
                                        disabled={moving}
                                        onClick={() => { if (!moving) setMoveDialogOpen(false); }}
                                        className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 hover:bg-gray-200 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700 disabled:opacity-60"
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        disabled={moveCount === 0 || moving}
                                        onClick={async () => {
                                            if (moving) return; // duplicate-submit guard
                                            setMoving(true);
                                            // Let the "Moving N items…" state
                                            // paint BEFORE onBulkMove's heavy
                                            // synchronous work, or the spinner
                                            // appears only after the freeze.
                                            await waitForNextPaint();
                                            // On success the parent ends the edit
                                            // mode, and the dialog goes with it.
                                            // On failure it stays for a retry.
                                            await onBulkMove();
                                            setMoving(false);
                                        }}
                                        className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-500 disabled:opacity-60 disabled:cursor-wait"
                                    >
                                        {moving ? (
                                            <>
                                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                                Moving {moveCount.toLocaleString()} item{moveCount === 1 ? '' : 's'}…
                                            </>
                                        ) : (
                                            'Continue'
                                        )}
                                    </Button>
                                </AlertDialogFooter>
                            </AlertDialogContent>
                        </AlertDialog>

                        <Button
                            variant="outline"
                            disabled={moving}
                            onClick={() => onEditModeChange(null)}
                            aria-label="Cancel"
                            title="Cancel - leave without moving"
                            className={`${LIST_ICON_BUTTON} text-gray-700 dark:text-zinc-300 disabled:opacity-60`}
                        >
                            <X className="w-4 h-4" />
                        </Button>
                    </>
                )}
            </div>

            {editMode && (
                <div ref={editBarRef} className="flex items-center gap-2 mb-2 px-1.5 py-1.5 rounded-lg bg-indigo-100/70 dark:bg-zinc-900/60 border border-indigo-200 dark:border-zinc-700/70 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                        <button
                            type="button"
                            onClick={() => onSelectMany(visibleIds)}
                            disabled={visibleIds.length === 0}
                            className="flex flex-col items-center leading-tight px-2 py-1 rounded bg-white dark:bg-zinc-800 border border-gray-300 dark:border-gray-600 text-gray-800 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-zinc-700 disabled:opacity-50"
                        >
                            <span>Select all</span>
                            <span className="text-gray-500 dark:text-gray-400 tabular-nums">({visibleIds.length})</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => onUnselectMany(visibleIds)}
                            disabled={visibleIds.length === 0}
                            className="flex flex-col items-center leading-tight px-2 py-1 rounded bg-white dark:bg-zinc-800 border border-gray-300 dark:border-gray-600 text-gray-800 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-zinc-700 disabled:opacity-50"
                        >
                            <span>Remove all</span>
                            <span className="text-gray-500 dark:text-gray-400 tabular-nums">({visibleIds.length})</span>
                        </button>
                    </div>
                    <span className="ml-auto text-gray-600 dark:text-gray-300">
                        {editMode === 'watchlist' ? 'In Watchlist:' : 'Selected:'}
                        {' '}
                        <span className="font-bold text-indigo-700 dark:text-amber-300">{selectedIds.size}</span>
                        <span className="text-gray-400 dark:text-gray-500"> / {filterCount}</span>
                    </span>
                </div>
            )}

            <div ref={boxRef} className={`flex-1 overflow-x-hidden scrollbar-gutter-stable ${isSorting ? 'overflow-hidden' : 'overflow-y-auto'}`}>
                <MotionConfig reducedMotion="user">
                <ul className={`relative flex flex-col gap-1 ${editMode ? 'py-0.5 px-0.5' : ''}`}>
                    <AnimatePresence mode="popLayout" custom={animateRows}>
                        {paginatedMedia.map((item, index) => {
                            const isTicked = editMode && selectedIds.has(item.id);
                            // In edit mode the right-pane focus is frozen and
                            // its highlight would mislead; ticked rows get a
                            // background of their own instead.
                            const showSingleHighlight = !editMode && selectedId === item.id;
                            const isKbFocused = editMode !== null && kbFocusId === item.id;
                            return (
                                <motion.li
                                    key={`${item.id}-${sortAsc}`}
                                    layout="position"
                                    custom={animateRows}
                                    variants={ROW_VARIANTS}
                                    exit="exit"
                                    initial={shownPage.isResized ? false : { opacity: 0, x: -20 }}
                                    // `inherit`, not `auto`: a row at rest must still be
                                    // blocked by an open Select, menu or dialog.
                                    // After a resize also at once: on a slow computer a row can
                                    // come back before it was removed, and `initial` is then
                                    // not used.
                                    animate={{
                                        opacity: 1, x: 0, pointerEvents: "inherit",
                                        ...(shownPage.isResized && { transition: { duration: 0 } }),
                                    }}
                                    whileHover={{ scale: 1.01 }}
                                    transition={{
                                        duration: 0.3,
                                        delay: index * rowDelay,
                                        ease: "easeOut",
                                        layout: { duration: animateRows ? 0.25 : 0, ease: "easeOut" },
                                    }}
                                    // The open title: a bar in the accent colour at the left and
                                    // a light tint, like the cards of the details pane.
                                    className={`${LIST_ROW} ${editMode ? 'py-[2.5px]' : 'py-[4.5px]'} text-gray-800 dark:text-gray-200 ${
                                        showSingleHighlight
                                            ? LIST_ROW_OPEN
                                            : isTicked
                                              ? 'bg-indigo-200 dark:bg-zinc-700/60'
                                              : LIST_ROW_HOVER
                                    } ${isKbFocused ? 'ring-2 ring-indigo-400 dark:ring-amber-400/70' : ''}`}
                                    onClick={() => {
                                        if (editMode) {
                                            // Sync keyboard cursor to the clicked row so a
                                            // subsequent ArrowKey continues from here, not
                                            // from wherever the cursor was last.
                                            setKbFocusId(item.id);
                                            onToggleId(item.id);
                                        } else {
                                            onSelect(item.id);
                                        }
                                    }}
                                >
                                    <span className="flex-1 min-w-0 break-words font-medium dark:font-normal text-gray-900 dark:text-gray-200">{item.title}</span>
                                    {editMode === 'watchlist' ? (
                                        <span
                                            className={`inline-flex items-center justify-center w-4 h-4 rounded border shrink-0 ${
                                                isTicked
                                                    ? 'bg-indigo-700 border-indigo-700 dark:bg-amber-400 dark:border-amber-400'
                                                    : 'bg-white/70 border-gray-400 dark:bg-transparent dark:border-gray-500'
                                            }`}
                                            aria-hidden
                                        >
                                            {isTicked && <Check className="w-3 h-3 text-white dark:text-black" />}
                                        </span>
                                    ) : editMode === 'move' ? (
                                        <span
                                            className={`inline-flex items-center gap-1 shrink-0 ${
                                                isTicked
                                                    ? bulkMoveMarkTone
                                                    : 'text-gray-300 dark:text-gray-600'
                                            }`}
                                            aria-hidden
                                        >
                                            <ArrowRight className="w-[18px] h-[18px]" />
                                            {mode === 'nest'
                                                ? <Heart className={`w-[18px] h-[18px] ${isTicked ? 'fill-current' : ''}`} />
                                                : <PackagePlus className="w-[18px] h-[18px]" />}
                                        </span>
                                    ) : (
                                        <span className="inline-flex items-center gap-1 shrink-0 font-bold dark:font-semibold tabular-nums text-indigo-700 dark:text-yellow-300">
                                            <Star className="w-3.5 h-3.5 fill-current" aria-hidden />
                                            {item.tmdbRating != null ? item.tmdbRating.toFixed(1) : item.imdbRating}
                                        </span>
                                    )}
                                </motion.li>
                            );
                        })}
                    </AnimatePresence>
                </ul>
                </MotionConfig>
            </div>

            {totalPages > 0 && (
                <div className={LIST_PAGES}>
                    <Button
                        variant="ghost"
                        onClick={prevPage}
                        disabled={page === 1}
                        className="text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700/70"
                    >
                        <ChevronLeft className="mr-1 h-4 w-4" /> Prev
                    </Button>
                    <div className="flex items-center gap-2 text-gray-600 dark:text-gray-300">
                        <Input
                            type="text"
                            value={manualPage}
                            onChange={handleManualPageChange}
                            onKeyDown={handleManualPageSubmit}
                            placeholder={String(page)}
                            className={LIST_PAGE_INPUT}
                        />
                        <span>/ {totalPages}</span>
                    </div>
                    <Button
                        variant="ghost"
                        onClick={nextPage}
                        disabled={page === totalPages}
                        className="text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700/70"
                    >
                        Next <ChevronRight className="ml-1 h-4 w-4" />
                    </Button>
                </div>
            )}
        </div>
    );
}