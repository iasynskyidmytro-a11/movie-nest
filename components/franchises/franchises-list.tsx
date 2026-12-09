'use client';

import { useState, useMemo, useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { ChevronLeft, ChevronRight, HelpCircle, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { matchesSearch } from "@/lib/search-normalization";
import { LIST_PANE, LIST_SEARCH_FIELD, LIST_SEARCH_INPUT, LIST_SEARCH_COUNT, LIST_ICON_BUTTON, LIST_ROW, LIST_ROW_OPEN, LIST_ROW_HOVER, LIST_PAGES, LIST_PAGE_INPUT } from "@/lib/list-styles";
import { IN_NEST_TINT_STRONG } from "@/lib/library-tint";
import { stripCollectionSuffix, type FranchiseSidebarRow } from "@/lib/franchises-service";
import type { FranchiseFilter } from "@/components/franchises/franchises-filter-bar";

interface FranchisesListProps {
  rows:       FranchiseSidebarRow[];   // already filtered by the parent
  totalCount: number;                  // for the "X / Y franchises" count
  selectedId: number | null;
  onSelect:   (id: number) => void;
  // Active top-row filter. The in-nest tint applies only under "popular",
  // where the list mixes owned and unowned; under the other filters every
  // row is owned, so the tint would be noise.
  filter:     FranchiseFilter;
}

// Left sidebar: search and a paged list, no action buttons.
//
// Sort: trust the server. `listFranchisesForSidebar` orders rows by the
// franchise score (`log10(totalVoteCount+1)² × weightedRating` DESC NULLS
// LAST, then collectionId ASC); filter and search keep that order. A client
// re-sort (e.g. by weightedRating alone) would undo the score and bring
// back the little-known franchises on top that the formula exists to stop.
//
// Keyboard: ArrowDown / ArrowUp move the selection, PageDown / PageUp jump a
// page, Home / End go to the first / last row. Skipped while focus is in a
// text field (typing shouldn't paginate).
export function FranchisesList({ rows, totalCount, selectedId, onSelect, filter }: FranchisesListProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(24);
  const [manualPage, setManualPage] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);

  // Viewport-aware page size — mirrors MediaList's 1080px breakpoint.
  // Shorter viewports (<= 1080px tall) fit 19 rows; taller fit 24.
  useEffect(() => {
    const mq = window.matchMedia("(max-height: 1080px)");
    const update = () => setItemsPerPage(mq.matches ? 19 : 24);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Server already orders `rows` correctly — no client re-sort.
  const filteredRows = useMemo(() => {
    if (!searchTerm.trim()) return rows;
    return rows.filter((r) => matchesSearch(r.name, searchTerm));
  }, [rows, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / itemsPerPage));

  useEffect(() => { setCurrentPage(1); }, [searchTerm]);
  useEffect(() => { setCurrentPage(1); }, [rows]);

  const safeCurrentPage = Math.min(currentPage, totalPages);
  const pageStart = (safeCurrentPage - 1) * itemsPerPage;
  const paginatedRows = filteredRows.slice(pageStart, pageStart + itemsPerPage);

  // Keep selection in sync with the visible filtered list. If the parent
  // filter dropped the selected row, jump to the first visible row so the
  // right pane never shows stale content.
  useEffect(() => {
    if (filteredRows.length === 0) return;
    if (selectedId == null) {
      onSelect(filteredRows[0].collectionId);
      return;
    }
    if (!filteredRows.some((r) => r.collectionId === selectedId)) {
      onSelect(filteredRows[0].collectionId);
    }
  }, [filteredRows, selectedId, onSelect]);

  // Auto-page to the selection when `selectedId` changes (parent, or an
  // arrow key crossing a page boundary).
  // `safeCurrentPage` must NOT be a dependency: with it, Prev/Next re-ran
  // the effect, found the selection on another page and jumped back, so
  // the pagination buttons seemed to do nothing.
  useEffect(() => {
    if (selectedId == null) return;
    const idx = filteredRows.findIndex((r) => r.collectionId === selectedId);
    if (idx < 0) return;
    setCurrentPage(Math.floor(idx / itemsPerPage) + 1);
  }, [selectedId, filteredRows, itemsPerPage]);

  // Keyboard navigation
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Don't intercept arrows while the search input has focus.
      const target = e.target as HTMLElement | null;
      if (target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      )) return;

      if (filteredRows.length === 0) return;
      const idx = selectedId == null
        ? -1
        : filteredRows.findIndex((r) => r.collectionId === selectedId);

      let nextIdx = idx;
      if (e.key === 'ArrowDown')      nextIdx = Math.min(filteredRows.length - 1, (idx < 0 ? 0 : idx + 1));
      else if (e.key === 'ArrowUp')   nextIdx = Math.max(0, (idx < 0 ? 0 : idx - 1));
      else if (e.key === 'PageDown')  nextIdx = Math.min(filteredRows.length - 1, idx + itemsPerPage);
      else if (e.key === 'PageUp')    nextIdx = Math.max(0, idx - itemsPerPage);
      else if (e.key === 'Home')      nextIdx = 0;
      else if (e.key === 'End')       nextIdx = filteredRows.length - 1;
      else return;

      e.preventDefault();
      if (nextIdx !== idx) onSelect(filteredRows[nextIdx].collectionId);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filteredRows, selectedId, itemsPerPage, onSelect]);

  // Scroll the selected row into view if it's off-screen within the
  // scroll container (e.g. after keyboard nav near the page boundary).
  useEffect(() => {
    if (selectedId == null) return;
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector(`[data-row-id="${selectedId}"]`) as HTMLElement | null;
    if (!el) return;
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (eRect.top < cRect.top || eRect.bottom > cRect.bottom) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedId, safeCurrentPage]);

  return (
    <div className={LIST_PANE}>
      {/* One header row, as on /nest and /wishlist (MediaList): the search
          field carrying the count ("12 / 340 franchises" when the filter or
          the search trims the list) and the ranking help beside it. */}
      <div className="flex items-center gap-2 mb-2">
        <div className={LIST_SEARCH_FIELD}>
          <Search className="w-4 h-4 shrink-0 text-gray-400 dark:text-zinc-500" aria-hidden />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search franchises…"
            aria-label="Search franchises"
            className={LIST_SEARCH_INPUT}
          />
          <span className={LIST_SEARCH_COUNT}>
            <span className="font-bold text-indigo-700 dark:text-amber-300">{filteredRows.length}</span>
            {filteredRows.length !== totalCount && (
              <span className="text-gray-400 dark:text-zinc-500"> / {totalCount}</span>
            )}
            {' '}franchise{totalCount === 1 ? '' : 's'}
          </span>
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              aria-label="Clear the search"
              title="Clear the search"
              className="shrink-0 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        {/* The ranking in plain words, without technical terms (no log10,
            weighted average). */}
        <TooltipProvider delayDuration={150}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                type="button"
                aria-label="How franchises are ranked"
                className={`${LIST_ICON_BUTTON} cursor-help text-gray-500 dark:text-zinc-400 hover:text-indigo-700 dark:hover:text-amber-400`}
              >
                <HelpCircle className="w-4 h-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left" className="z-[9999] max-w-xs text-xs leading-relaxed">
              Franchises are ranked using a combination of rating
              and popularity. The more well-known the movies in a
              franchise are, the higher it appears in the list.
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div ref={listRef} className="flex-1 overflow-x-hidden overflow-y-auto scrollbar-gutter-stable">
        {filteredRows.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400 py-12 text-center">
            {searchTerm.trim().length > 0
              ? "No franchises found"
              : "No franchises in this filter"}
          </p>
        ) : (
          <ul className="space-y-1">
            {paginatedRows.map((row, index) => {
              const isSelected = selectedId === row.collectionId;
              const pctStr     = `${Math.round(row.ownedPercent * 100)}%`;
              // Emerald tint for franchises with any owned film (as on
              // /discover and /people), only under "popular" - see the
              // `filter` prop. The selected state wins.
              const isInNest = filter === 'popular' && row.ownedNestCount > 0;
              return (
                <motion.li
                  key={row.collectionId}
                  data-row-id={row.collectionId}
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  whileHover={{ scale: 1.01 }}
                  transition={{ duration: 0.3, delay: index * 0.018, ease: "easeOut" }}
                  onClick={() => onSelect(row.collectionId)}
                  className={`${LIST_ROW} py-[4.5px] text-gray-800 dark:text-gray-200 ${
                    isSelected
                      ? LIST_ROW_OPEN
                      : isInNest
                        ? IN_NEST_TINT_STRONG
                        : LIST_ROW_HOVER
                  }`}
                >
                  <span className="flex-1 min-w-0 break-words font-medium dark:font-normal text-gray-900 dark:text-gray-200">
                    {stripCollectionSuffix(row.name)}
                  </span>
                  <span className="text-xs tabular-nums shrink-0 text-gray-600 dark:text-gray-400">
                    {row.ownedNestCount}/{row.totalParts} · {pctStr}
                  </span>
                </motion.li>
              );
            })}
          </ul>
        )}
      </div>

      {totalPages > 1 && (
        <div className={LIST_PAGES}>
          <Button
            variant="ghost"
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            disabled={safeCurrentPage === 1}
            className="text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700/70"
          >
            <ChevronLeft className="mr-1 h-4 w-4" /> Prev
          </Button>
          <div className="flex items-center gap-2 text-gray-600 dark:text-gray-300">
            <Input
              type="text"
              value={manualPage}
              onChange={(e) => setManualPage(e.target.value.replace(/[^0-9]/g, ""))}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                const n = parseInt(manualPage, 10);
                if (Number.isFinite(n) && n >= 1 && n <= totalPages) setCurrentPage(n);
                setManualPage("");
              }}
              placeholder={String(safeCurrentPage)}
              className={LIST_PAGE_INPUT}
            />
            <span>/ {totalPages}</span>
          </div>
          <Button
            variant="ghost"
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            disabled={safeCurrentPage === totalPages}
            className="text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700/70"
          >
            Next <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}
