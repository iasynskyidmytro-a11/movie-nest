'use client';

import { useEffect, useRef } from 'react';
import { Star } from 'lucide-react';
import { LIST_PANE, LIST_ROW, LIST_ROW_OPEN, LIST_ROW_HOVER } from '@/lib/list-styles';
import { IN_NEST_TINT_STRONG, IN_WISHLIST_TINT_STRONG } from '@/lib/library-tint';
import { formatRankedBy, formatRevenueBillions } from './format-revenue';
import { useTopMovieStoreStatus } from './use-top-movie-store-status';
import type { SortKey, TopMovieItem } from './top-movie-card';

// The left column of the view of a whole top (Top 30, Top 100): the /nest list's
// pane and rows (lib/list-styles), with all places in one scrolling list - no
// pages, search or bulk edit. A click opens the title in TopMovieDetailsPane;
// ArrowUp / ArrowDown move through the list. Each row binds to the
// MediaStatusStore, so an add in the pane repaints just that row.

// Height of both panes in a large window, for the width of the poster:
// the value of `--pane-h` (app/globals.css), set on the element around them.
// /nest's panes are 100vh - 14rem under a 4rem filter bar; here the bar and page
// padding take 6.5rem + 2px (2rem padding, a 2.5rem + 2px toggle row, a 1rem
// gap, 1rem bottom padding), and on screens up to 1080px tall 4.75rem + 2px
// (0.75rem, the row, 0.5rem, 1rem) - not counted here, the poster never grows
// there.
export const TOP_PANE_HEIGHT =
  '[--pane-h:calc(100vh_-_16.5rem_-_2px)]';

export function topItemKey(item: Pick<TopMovieItem, 'mediaType' | 'tmdbId'>): string {
  return `${item.mediaType}:${item.tmdbId}`;
}

export type TopMoviesListProps = {
  items:       TopMovieItem[];
  sort:        SortKey;
  selectedKey: string;
  onSelect:    (item: TopMovieItem) => void;
};

export function TopMoviesList({ items, sort, selectedKey, onSelect }: TopMoviesListProps) {
  // ArrowUp / ArrowDown move the selection, as on /nest. Not while typing in
  // a field, with a modifier held, or while a dialog (the DeepDive window, a
  // trailer) is open over the page.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const at = items.findIndex((it) => topItemKey(it) === selectedKey);
      const next = items[Math.min(items.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (!next) return;
      e.preventDefault();
      onSelect(next);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [items, selectedKey, onSelect]);

  return (
    <div className={LIST_PANE}>
      <div className="flex-1 overflow-x-hidden overflow-y-auto scrollbar-gutter-stable">
        <ol className="space-y-1">
          {items.map((item, index) => {
            const key = topItemKey(item);
            return (
              <TopMoviesListRow
                key={key}
                rank={index + 1}
                item={item}
                sort={sort}
                open={key === selectedKey}
                onSelect={onSelect}
              />
            );
          })}
        </ol>
      </div>
    </div>
  );
}

// Podium colours for the place, as in the Top 10 wreaths. A lighter tone falls below
// 4.5:1 in the light theme, on the open row and on the rows of the library; in the
// dark one the places without a colour are lighter on the rows of the library.
function rankColor(rank: number, isInLibrary: boolean): string {
  return rank === 1
    ? 'text-amber-900 dark:text-amber-300'
    : rank === 2
      ? 'text-slate-700 dark:text-zinc-300'
      : rank === 3
        ? 'text-orange-900 dark:text-orange-300'
        : `text-gray-700 ${isInLibrary ? 'dark:text-zinc-300' : 'dark:text-zinc-400'}`;
}

function TopMoviesListRow({
  rank,
  item,
  sort,
  open,
  onSelect,
}: {
  rank:     number;
  item:     TopMovieItem;
  sort:     SortKey;
  open:     boolean;
  onSelect: (item: TopMovieItem) => void;
}) {
  const { effectiveItem } = useTopMovieStoreStatus(item);
  const inNest = effectiveItem.inLibrary && !effectiveItem.inWishList;
  const planned = effectiveItem.inWishList;

  // Keep the open row in view when the selection moves with the arrow keys.
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  const rankedBy = sort === 'revenue' ? formatRevenueBillions(item.revenue) : formatRankedBy(sort, item);

  return (
    <li ref={ref}>
      <button
        type="button"
        onClick={() => onSelect(item)}
        aria-current={open ? 'true' : undefined}
        title={item.title}
        className={`${LIST_ROW} w-full py-[calc(4.5*var(--design-px))] text-left text-gray-800 dark:text-gray-200 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 dark:focus-visible:ring-amber-400 ${
          open ? LIST_ROW_OPEN : inNest ? IN_NEST_TINT_STRONG : planned ? IN_WISHLIST_TINT_STRONG : LIST_ROW_HOVER
        }`}
      >
        <span className={`w-7 shrink-0 text-right text-sm font-bold tabular-nums ${rankColor(rank, inNest || planned)}`}>
          <span className="sr-only">Rank </span>
          {rank}
        </span>
        <span className="flex-1 min-w-0 break-words font-medium dark:font-normal text-gray-900 dark:text-gray-200">
          {item.title}
          {(inNest || planned) && <span className="sr-only">{inNest ? ' (in Nest)' : ' (Planned)'}</span>}
        </span>
        {sort !== 'rating' ? (
          <span className={`shrink-0 font-bold dark:font-semibold tabular-nums ${
            sort === 'votes' ? 'text-indigo-700 dark:text-yellow-300' : 'text-emerald-800 dark:text-emerald-400'
          }`}>
            {rankedBy || '-'}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 shrink-0 font-bold dark:font-semibold tabular-nums text-indigo-700 dark:text-yellow-300">
            <Star className="w-3.5 h-3.5 fill-current" aria-hidden />
            {item.voteAverage != null ? item.voteAverage.toFixed(1) : '-'}
          </span>
        )}
      </button>
    </li>
  );
}
