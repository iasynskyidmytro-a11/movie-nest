'use client';

import { useEffect, useRef } from 'react';
import {
  Loader2,
  AlertTriangle,
  CircleCheck,
  CircleX,
  CircleSlash,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ProgressEntry, ImportSummary } from '@/components/bulk-import/bulk-import-types';

// ── Step 3: Progress + summary ───────────────────────────────────────────────

export function Step3Progress({
  total,
  done,
  log,
  summary,
  error,
  onClose,
}: {
  total: number;
  done: number;
  log: ProgressEntry[];
  summary: ImportSummary | null;
  error: string | null;
  onClose: () => void;
}) {
  const progressPct = total > 0 ? Math.round((done / total) * 100) : 0;
  const isFinished = summary != null || error != null;

  // Auto-scroll the log to the bottom as new entries arrive — same pattern
  // as a chat transcript. ScrollIntoView on a tail anchor is the cheapest
  // way to do it without subscribing to scroll events.
  const tailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tailRef.current?.scrollIntoView({ block: 'end' });
  }, [log.length]);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {!isFinished && (
        <div className="shrink-0 px-6 pt-4 pb-3 border-b border-gray-200 dark:border-zinc-800">
          <div className="flex items-center justify-between text-sm mb-2">
            <span className="font-semibold text-gray-900 dark:text-white inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-amber-400" />
              Importing…
            </span>
            <span className="text-gray-500 dark:text-zinc-500 tabular-nums">
              {done} / {total} ({progressPct}%)
            </span>
          </div>
          <div className="h-2 rounded-full bg-gray-100 dark:bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-indigo-600 dark:bg-amber-400 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* `divide-y` hairlines keep a wrapped title visually tied to its own
          status pill on the right. */}
      {/* `[scrollbar-gutter:stable]` reserves vertical space for the
          scrollbar even before it appears, so the log content doesn't
          shift sideways when the first overflowing row arrives. */}
      <div className="flex-1 min-h-0 overflow-y-auto px-6 text-sm divide-y divide-gray-100 dark:divide-zinc-800/60 [scrollbar-gutter:stable]">
        {log.map((entry, i) => (
          <div key={`${entry.index}-${i}`} className="flex items-start gap-2 py-1.5">
            <StatusIcon status={entry.status} />
            <span className="flex-1">
              <span className="font-medium text-gray-900 dark:text-white">
                {entry.title}
              </span>
              {entry.matchedTitle && entry.matchedTitle !== entry.title && (
                <span className="text-gray-500 dark:text-zinc-500">
                  {' '}→ matched <em>{entry.matchedTitle}</em>
                </span>
              )}
              {entry.error && (
                <span className="text-red-600 dark:text-red-400">
                  {' '}- {entry.error}
                </span>
              )}
            </span>
            <span className={`text-xs uppercase tracking-wider shrink-0 font-bold ${STATUS_COLOR_CLASS[entry.status]}`}>
              {STATUS_LABEL[entry.status]}
            </span>
          </div>
        ))}
        <div ref={tailRef} />
      </div>

      {isFinished && (
        <div className="shrink-0 border-t border-gray-200 dark:border-zinc-800 px-6 py-4 space-y-3">
          {summary && (
            <div className="grid grid-cols-4 gap-3 text-center">
              <SummaryCell
                count={summary.added}
                label="Added"
                status="added"
              />
              <SummaryCell
                count={summary.alreadyInLibrary}
                label="Already in library"
                status="already-in-library"
              />
              <SummaryCell
                count={summary.noMatch}
                label="No match"
                status="no-match"
              />
              <SummaryCell
                count={summary.failed}
                label="Failed"
                status="failed"
              />
            </div>
          )}
          {error && (
            <p className="text-sm text-red-600 dark:text-red-400 inline-flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <Button
              onClick={onClose}
              className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-300"
            >
              Done
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

const STATUS_LABEL: Record<ProgressEntry['status'], string> = {
  added: 'Added',
  'already-in-library': 'Already in',
  'no-match': 'No match',
  failed: 'Failed',
};

// Per-status palette shared by the log icons and the summary cells, so the
// two match. Orange keeps "already in library" apart from added (emerald),
// no-match (gray: informational, not an error) and failed (red).
const STATUS_COLOR_CLASS: Record<ProgressEntry['status'], string> = {
  added: 'text-emerald-700 dark:text-emerald-400',
  'already-in-library': 'text-orange-700 dark:text-orange-400',
  'no-match': 'text-gray-500 dark:text-zinc-500',
  failed: 'text-red-700 dark:text-red-400',
};

function StatusIcon({ status }: { status: ProgressEntry['status'] }) {
  const cls = `w-4 h-4 shrink-0 mt-0.5 ${STATUS_COLOR_CLASS[status]}`;
  if (status === 'added') return <CircleCheck className={cls} />;
  if (status === 'already-in-library') return <CircleSlash className={cls} />;
  if (status === 'no-match') return <CircleX className={cls} />;
  return <AlertTriangle className={cls} />;
}

function SummaryCell({
  count,
  label,
  status,
}: {
  count: number;
  label: string;
  status: ProgressEntry['status'];
}) {
  return (
    <div className="rounded-lg border border-gray-200 dark:border-zinc-800 p-2">
      <div className={`text-2xl font-bold tabular-nums ${STATUS_COLOR_CLASS[status]}`}>
        {count}
      </div>
      <div className={`text-[0.625rem] uppercase tracking-wider ${STATUS_COLOR_CLASS[status]}`}>
        {label}
      </div>
    </div>
  );
}
