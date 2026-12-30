'use client';

import { useState, useMemo, useCallback } from "react";
import {
  FranchisesFilterBar,
  type FranchiseFilter,
} from "@/components/franchises/franchises-filter-bar";
import { FranchisesList } from "@/components/franchises/franchises-list";
import { FranchisesDetailPane } from "@/components/franchises/franchises-detail-pane";
import { toast } from "@/hooks/use-toast";
import { stripCollectionSuffix } from "@/lib/franchise-name";
import type { FranchiseSidebarRow } from "@/lib/franchises-service";
import { LIST_COLUMNS } from "@/lib/list-styles";

interface FranchisesDashboardProps {
  rows: FranchiseSidebarRow[];
}

// Top-level client wrapper for /franchises: owns the filter and selection
// state, with the filter bar above a FranchisesList | FranchisesDetailPane
// grid.

// Filter predicates - keep in sync with docs/project-context/FEATURES.md, § 9.
// "Popular" is the default (any cached franchise with >= 2 released parts).
function applyFilter(rows: FranchiseSidebarRow[], filter: FranchiseFilter): FranchiseSidebarRow[] {
  switch (filter) {
    case 'popular':
      // Note: released-parts visibility (>= 2) already enforced server-side
      // by the listFranchisesForSidebar SQL. This client predicate is the
      // identity filter — every row sent up qualifies as "popular".
      return rows;
    case 'in_nest':
      return rows.filter((r) => r.ownedNestCount >= 1);
    case 'in_progress':
      return rows.filter((r) => r.ownedNestCount > 0 && r.ownedNestCount < r.totalParts);
    case 'completed':
      return rows.filter((r) => r.totalParts > 0 && r.ownedNestCount === r.totalParts);
  }
}

export function FranchisesDashboard({ rows }: FranchisesDashboardProps) {
  const [filter, setFilter] = useState<FranchiseFilter>('popular');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Franchises found unavailable while the page is open (the detail pane's
  // fetch answered 404 - see FranchisesDetailPane): deleted at TMDb, or
  // hidden, as when no visible part is left. The server leaves them out of
  // its next list; until then the page hides them itself. Everything below -
  // the list, the filter counts, the selection - works on `liveRows`.
  const [goneIds, setGoneIds] = useState<ReadonlySet<number>>(() => new Set());
  const liveRows = useMemo(
    () => (goneIds.size === 0 ? rows : rows.filter((r) => !goneIds.has(r.collectionId))),
    [rows, goneIds],
  );

  const filteredRows = useMemo(() => applyFilter(liveRows, filter), [liveRows, filter]);

  const counts = useMemo<Record<FranchiseFilter, number>>(() => ({
    popular:     applyFilter(liveRows, 'popular').length,
    in_nest:     applyFilter(liveRows, 'in_nest').length,
    in_progress: applyFilter(liveRows, 'in_progress').length,
    completed:   applyFilter(liveRows, 'completed').length,
  }), [liveRows]);

  const selectedRow = selectedId != null
    ? liveRows.find((r) => r.collectionId === selectedId) ?? null
    : null;

  // Take a gone franchise off the list. If it was the open one, open the
  // franchise that takes its place (the next one, or the one before it at
  // the end of the list): with no selection the list would open its first
  // row and go back to page 1, losing the place the user was at.
  const handleGone = useCallback((collectionId: number) => {
    if (goneIds.has(collectionId)) return;
    const gone = rows.find((r) => r.collectionId === collectionId);
    setGoneIds((prev) => new Set(prev).add(collectionId));
    if (selectedId === collectionId) {
      const idx = filteredRows.findIndex((r) => r.collectionId === collectionId);
      const neighbour = idx < 0 ? null : (filteredRows[idx + 1] ?? filteredRows[idx - 1] ?? null);
      setSelectedId(neighbour ? neighbour.collectionId : null);
    }
    toast({
      title:       'Franchise removed',
      description: `${gone ? `"${stripCollectionSuffix(gone.name)}"` : 'This franchise'} is no longer available, so it is gone from the list.`,
    });
  }, [goneIds, rows, selectedId, filteredRows]);

  return (
    <div className="flex-1 min-h-0 flex flex-col pt-4">
      <FranchisesFilterBar active={filter} onChange={setFilter} counts={counts} />

      <div className={LIST_COLUMNS}>
        <div>
          <FranchisesList
            rows={filteredRows}
            totalCount={liveRows.length}
            selectedId={selectedId}
            onSelect={setSelectedId}
            filter={filter}
          />
        </div>
        <div>
          <FranchisesDetailPane row={selectedRow} onGone={handleGone} />
        </div>
      </div>
    </div>
  );
}
