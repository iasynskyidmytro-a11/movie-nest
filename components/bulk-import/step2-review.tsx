'use client';

import { useMemo, useState } from 'react';
import {
  Loader2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { type SkippedFile, type Confidence } from '@/lib/bulk-import-parser';
import { HARD_CAP, SOFT_WARNING_THRESHOLD, SKIP_REASON_LABEL } from '@/components/bulk-import/bulk-import-types';
import type { EditableItem, PreviewResult } from '@/components/bulk-import/bulk-import-types';
import { Step2Row } from '@/components/bulk-import/step2-row';

// ── Step 2: Review ───────────────────────────────────────────────────────────

export function Step2Review({
  items,
  setItems,
  skipped,
  validSelected,
  totalSelected,
  previewByRowId,
  previewLoading,
  onCancel,
  onImport,
  onBack,
}: {
  items: EditableItem[];
  setItems: React.Dispatch<React.SetStateAction<EditableItem[]>>;
  skipped: SkippedFile[];
  validSelected: number;
  totalSelected: number;
  previewByRowId: Map<string, PreviewResult>;
  previewLoading: boolean;
  onCancel: () => void;
  onImport: () => void;
  onBack: () => void;
}) {
  const [showSkipped, setShowSkipped] = useState(false);
  // Filter by match outcome (post-preview) when available, falling back to
  // parser confidence pre-preview. The dropdown labels describe the
  // displayed pill, so the filter results match user intuition.
  type MatchFilter =
    | 'all'
    | 'high'
    | 'medium'
    | 'low'
    | 'ambiguous'
    | 'no-match';
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all');

  const visibleItems = useMemo(() => {
    if (matchFilter === 'all') return items;
    if (matchFilter === 'ambiguous') {
      return items.filter(
        (i) => previewByRowId.get(i.rowId)?.status === 'ambiguous',
      );
    }
    if (matchFilter === 'no-match') {
      return items.filter(
        (i) => previewByRowId.get(i.rowId)?.status === 'no-match',
      );
    }
    // 'high' / 'medium' / 'low': the match confidence after preview, the
    // parser's confidence only while preview is pending. No-match /
    // ambiguous / failed rows are excluded, so a no-match row whose filename
    // parsed as 'high' doesn't leak into High.
    return items.filter((i) => {
      const preview = previewByRowId.get(i.rowId);
      if (preview?.status === 'no-match') return false;
      if (preview?.status === 'ambiguous') return false;
      if (preview?.status === 'failed') return false;
      const confidence: Confidence =
        preview?.status === 'matched' && preview.matchConfidence
          ? preview.matchConfidence
          : i.confidence;
      return confidence === matchFilter;
    });
  }, [items, matchFilter, previewByRowId]);

  // Skip-reason counts for the collapsed report — one count per reason in
  // the movie-only union (not-video / hidden / series-episode / no-year).
  const skippedCounts = useMemo(() => {
    const counts: Record<SkippedFile['reason'], number> = {
      'not-video': 0,
      hidden: 0,
      'series-episode': 0,
      'no-year': 0,
    };
    for (const s of skipped) counts[s.reason]++;
    return counts;
  }, [skipped]);

  function patchRow(rowId: string, patch: Partial<EditableItem>) {
    setItems((prev) =>
      prev.map((i) => (i.rowId === rowId ? { ...i, ...patch } : i)),
    );
  }

  function removeRow(rowId: string) {
    setItems((prev) => prev.filter((i) => i.rowId !== rowId));
  }

  function setAllDestination(destination: 'nest' | 'wishlist') {
    setItems((prev) => prev.map((i) => ({ ...i, destination })));
  }

  function setAllSelected(selected: boolean) {
    setItems((prev) => prev.map((i) => ({ ...i, selected })));
  }

  const overCap = validSelected > HARD_CAP;

  return (
    <>
      <div className="shrink-0 px-6 py-3 border-b border-gray-200 dark:border-zinc-800 flex flex-wrap items-center gap-3 text-sm">
        <span className="font-semibold text-gray-900 dark:text-white">
          {validSelected}{' '}
          <span className="font-normal text-gray-500 dark:text-zinc-500">
            of {items.length} selected
          </span>
        </span>
        {totalSelected !== validSelected && (
          <span className="text-amber-700 dark:text-amber-400 inline-flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" />
            {totalSelected - validSelected} need a valid title and year
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {/* Batch actions and the confidence filter are disabled while
              the preview pass runs — the table is replaced by a progress
              block below, so these buttons would have no target. */}
          <Button variant="outline" size="sm" onClick={() => setAllSelected(true)} disabled={previewLoading}>
            Select all
          </Button>
          <Button variant="outline" size="sm" onClick={() => setAllSelected(false)} disabled={previewLoading}>
            Deselect all
          </Button>
          <Button variant="outline" size="sm" onClick={() => setAllDestination('nest')} disabled={previewLoading}>
            All → Nest
          </Button>
          <Button variant="outline" size="sm" onClick={() => setAllDestination('wishlist')} disabled={previewLoading}>
            All → Planned
          </Button>
          <Select
            value={matchFilter}
            onValueChange={(v) => setMatchFilter(v as MatchFilter)}
            disabled={previewLoading}
          >
            <SelectTrigger className="w-[10rem] h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All matches</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="low">Low</SelectItem>
              <SelectItem value="ambiguous">Ambiguous</SelectItem>
              <SelectItem value="no-match">No match</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {validSelected >= SOFT_WARNING_THRESHOLD && (
        <div className="shrink-0 px-6 py-2 bg-amber-50 dark:bg-amber-500/10 border-b border-amber-200 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
          <Info className="w-3.5 h-3.5 shrink-0" />
          {validSelected} items will take roughly{' '}
          {Math.ceil((validSelected * 200) / 5 / 1000)} seconds to import.
          You can keep this tab open and watch progress live.
        </div>
      )}
      {overCap && (
        <div className="shrink-0 px-6 py-2 bg-red-50 dark:bg-red-500/10 border-b border-red-200 dark:border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          Selection exceeds the {HARD_CAP}-item cap per import. Deselect{' '}
          {validSelected - HARD_CAP} rows or split into two passes.
        </div>
      )}

      {/* Overflow-y switches based on mode: `auto` for the table (rows can
          spill, scroll is expected) vs `hidden` for the progress block
          (content is sized to fit, no scroll should ever appear). */}
      <div className={`flex-1 min-h-0 ${previewLoading ? 'overflow-hidden' : 'overflow-y-auto'}`}>
        {previewLoading ? (
          // No table while the preview streams: half-badged rows are
          // confusing, and every preview event is a state update that
          // re-renders the whole table (slow with 200+ rows).
          <PreviewProgress
            done={previewByRowId.size}
            total={items.length}
          />
        ) : (
          <table className="w-full text-sm">
            {/* Sticky header: the bg goes on each <th>, not on <thead> - with
                `border-collapse: collapse` the thead background is not
                painted and rows would bleed through during scroll. */}
            <thead className="sticky top-0 z-10 text-xs uppercase tracking-wider text-gray-500 dark:text-zinc-500">
              <tr>
                <th className="w-8 px-3 py-2 bg-white dark:bg-zinc-900 border-b border-gray-200 dark:border-zinc-800"></th>
                <th className="text-left pl-2 pr-[2.6875rem] py-2 bg-white dark:bg-zinc-900 border-b border-gray-200 dark:border-zinc-800">Title</th>
                {/* Year and the columns right of it (and their tbody cells)
                    are nudged 35px left with translateX: transforms don't
                    change column widths, so the table grid stays intact. */}
                <th className="text-left pl-0 pr-2 py-2 w-20 bg-white dark:bg-zinc-900 border-b border-gray-200 dark:border-zinc-800 -translate-x-[2.1875rem]">Year</th>
                <th className="text-left pl-0 pr-2 py-2 w-[7.9375rem] bg-white dark:bg-zinc-900 border-b border-gray-200 dark:border-zinc-800 -translate-x-[2.1875rem]">Destination</th>
                <th
                  className="text-left px-2 py-2 w-24 bg-white dark:bg-zinc-900 border-b border-gray-200 dark:border-zinc-800 -translate-x-[2.1875rem]"
                  title="Match outcome - 'High' for exact-year hit, 'Medium' for ±1 year, 'Low' for weak title match, 'Ambiguous' for multiple candidates, 'No match' for nothing found."
                >
                  Match
                </th>
                <th
                  className="text-left px-2 py-2 w-[12.5rem] bg-white dark:bg-zinc-900 border-b border-gray-200 dark:border-zinc-800 -translate-x-[2.1875rem]"
                  title="Why this match isn't exact - year mismatch, title mismatch, or multiple candidates that need a manual pick."
                >
                  Match details
                </th>
                <th className="w-16 px-3 py-2 bg-white dark:bg-zinc-900 border-b border-gray-200 dark:border-zinc-800 -translate-x-[2.1875rem]"></th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => (
                <Step2Row
                  key={item.rowId}
                  item={item}
                  preview={previewByRowId.get(item.rowId)}
                  onPatch={(patch) => patchRow(item.rowId, patch)}
                  onRemove={() => removeRow(item.rowId)}
                />
              ))}
              {visibleItems.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-sm text-gray-500 dark:text-zinc-500">
                    No items match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {/* Skipped report — hidden during preview so the progress block can
            occupy the full panel height without pushing into a scroll. */}
        {!previewLoading && skipped.length > 0 && (
          <div className="border-t border-gray-200 dark:border-zinc-800 px-6 py-3 text-xs">
            <button
              type="button"
              onClick={() => setShowSkipped((v) => !v)}
              className="flex items-center gap-1.5 text-gray-600 dark:text-zinc-400 hover:text-indigo-700 dark:hover:text-amber-400 transition-colors"
            >
              {showSkipped ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span className="font-semibold">{skipped.length}</span> files were not added to the import list
            </button>
            {showSkipped && (
              <ul className="mt-2 ml-5 space-y-0.5 text-gray-500 dark:text-zinc-500">
                {(Object.keys(skippedCounts) as SkippedFile['reason'][])
                  .filter((r) => skippedCounts[r] > 0)
                  .map((r) => (
                    <li key={r}>
                      <span className="font-semibold text-gray-700 dark:text-zinc-400">
                        {skippedCounts[r]}
                      </span>{' '}
                      {SKIP_REASON_LABEL[r]}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="shrink-0 px-6 py-3 border-t border-gray-200 dark:border-zinc-800 flex justify-between items-center">
        <Button variant="ghost" size="sm" onClick={onBack}>
          ← Pick a different folder
        </Button>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            onClick={onImport}
            disabled={validSelected === 0 || overCap || previewLoading}
            className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-300 disabled:opacity-50"
          >
            Import {validSelected} {validSelected === 1 ? 'item' : 'items'}
          </Button>
        </div>
      </div>
    </>
  );
}

// ── Preview progress block (shown while the dry-run streams) ─────────────────
// Replaces the table during the preview (see Step2Review). `done` is the
// parent's `previewByRowId.size`, which grows with each streamed result.
function PreviewProgress({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div className="h-full flex flex-col items-center justify-center px-8 py-12 gap-5">
      <Loader2 className="w-10 h-10 animate-spin text-indigo-700 dark:text-amber-400" />
      <div className="text-center space-y-1">
        <p className="text-base font-bold text-gray-900 dark:text-white">
          Scanning your library
        </p>
        <p className="text-sm text-gray-600 dark:text-zinc-400">
          Matching titles against TMDB and checking which ones are already in
          your Nest or Planned list.
        </p>
      </div>
      <div className="w-full max-w-md">
        <div className="flex items-center justify-between text-xs mb-1.5">
          <span className="text-gray-600 dark:text-zinc-400">
            {done} / {total} files
          </span>
          <span className="font-bold tabular-nums text-indigo-700 dark:text-amber-400">
            {pct}%
          </span>
        </div>
        <div className="h-2 rounded-full bg-gray-100 dark:bg-zinc-800 overflow-hidden">
          <div
            className="h-full bg-indigo-700 dark:bg-amber-400 transition-all duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
      <p className="text-[0.6875rem] text-gray-500 dark:text-zinc-500 max-w-md text-center">
        The table will appear once scanning is done - usually 5-30 seconds
        depending on folder size.
      </p>
    </div>
  );
}
