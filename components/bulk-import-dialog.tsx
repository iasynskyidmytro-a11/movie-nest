'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FolderUp, X, Check } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/hooks/use-toast';
import { analyzeDirectory, type SkippedFile } from '@/lib/bulk-import-parser';
import { HARD_CAP } from '@/components/bulk-import/bulk-import-types';
import type {
  Step,
  EditableItem,
  ProgressEntry,
  ImportSummary,
  PreviewResult,
} from '@/components/bulk-import/bulk-import-types';
import { Step1Pick } from '@/components/bulk-import/step1-pick';
import { Step2Review } from '@/components/bulk-import/step2-review';
import { Step3Progress } from '@/components/bulk-import/step3-progress';

// ── Bulk-import dialog (3-step modal) ────────────────────────────────────────
//   1. Pick   - folder picker (<input type="file" webkitdirectory>), parsed
//               on-device.
//   2. Review - editable preview of parsed items + collapsed "skipped" report.
//   3. Run    - POST /api/movies/bulk-import (SSE); per-item events feed a live
//               log + progress bar. Done closes with router.refresh().
//
// Cancel during step 3 aborts the request and discards in-flight results; the
// server keeps rows already written, and bulk-import is idempotent, so a
// re-run is safe.

/**
 * Dialog wrapper around BulkImportFlow (the /discover quick action). The
 * flow mounts only while `open`; closing unmounts it, which discards its
 * state and aborts any in-flight import. Pages (e.g. /transfer) render
 * BulkImportFlow inline instead.
 */
export function BulkImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl [@media(max-height:1080px)]:max-w-[1054px] [@media(min-width:1780px)_and_(min-height:1530px)]:max-w-[1126px] h-[85vh] [@media(max-height:1080px)]:h-[calc(85vh+280px)] [@media(min-width:1780px)_and_(min-height:1530px)]:h-[74.2vh] p-0 overflow-hidden bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700 flex flex-col">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-3 border-b border-gray-200 dark:border-zinc-800">
          <DialogTitle className="flex items-center gap-2 text-indigo-700 dark:text-amber-400">
            <FolderUp className="w-5 h-5" />
            Import from folder
          </DialogTitle>
        </DialogHeader>
        {open && <BulkImportFlow onExit={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Three-step folder import (pick → review → progress + summary), inside a
 * Dialog or inline on a page. It resets to 'pick' on exit, so the next use
 * starts fresh whether the host keeps it mounted or not; `onExit` lets the
 * host react to finish or cancel.
 */
export function BulkImportFlow({ onExit }: { onExit?: () => void }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>('pick');
  const [items, setItems] = useState<EditableItem[]>([]);
  const [skipped, setSkipped] = useState<SkippedFile[]>([]);
  const [progressLog, setProgressLog] = useState<ProgressEntry[]>([]);
  const [progressDone, setProgressDone] = useState(0);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Preview state — populated by the auto-fired dry-run on entry to Step 2.
  // Keyed by `rowId` (not array index) so it survives the user removing rows
  // mid-preview without misaligning results.
  const [previewByRowId, setPreviewByRowId] = useState<Map<string, PreviewResult>>(
    () => new Map(),
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewAbortRef = useRef<AbortController | null>(null);

  // Cleanup on unmount: abort both the import and any in-flight preview.
  // Covers Dialog close (the wrapper unmounts the flow via `{open && ...}`)
  // and navigation away from a page hosting the flow inline.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      previewAbortRef.current?.abort();
    };
  }, []);

  function resetFlow() {
    setStep('pick');
    setItems([]);
    setSkipped([]);
    setProgressLog([]);
    setProgressDone(0);
    setSummary(null);
    setImportError(null);
    setPreviewByRowId(new Map());
    setPreviewLoading(false);
    abortRef.current?.abort();
    abortRef.current = null;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
  }

  function handleFiles(files: FileList) {
    const rawFiles = Array.from(files);

    // Some browsers DO fire `change` with an empty FileList for empty
    // folders (Firefox in particular). Cover that path too — the cancel
    // handler in Step1Pick covers Chrome/Edge's "no event at all" path.
    if (rawFiles.length === 0) {
      toast({
        variant: 'destructive',
        title: 'No importable movie files found',
        description:
          'The selected folder appears to be empty or contains no files the browser can read.',
      });
      return;
    }

    const entries = rawFiles.map((f) => {
      // webkitRelativePath is the path inside the picked root; falls back to
      // bare name only if a non-directory file was somehow passed in.
      type FileWithPath = File & { webkitRelativePath?: string };
      const wrp = (f as FileWithPath).webkitRelativePath;
      return { relativePath: wrp && wrp.length > 0 ? wrp : f.name };
    });

    const { items: parsed, skipped: skippedFiles } = analyzeDirectory(entries);

    if (parsed.length === 0) {
      toast({
        variant: 'destructive',
        title: 'No importable movie files found',
        description:
          'Choose video files named like Title (Year), or Blu-ray/DVD folders that contain BDMV or VIDEO_TS files.',
      });
      return;
    }

    const editableItems = parsed.map((p, i) => ({
      ...p,
      rowId: `movie-${p.title}-${p.year ?? 'noyear'}-${i}`,
      // Default selection: include high+medium, exclude low. The user can
      // tick low-confidence rows back on after fixing the title/year.
      selected: p.confidence !== 'low',
      destination: 'nest' as const,
      original: {
        title: p.title,
        year: p.year,
      },
      selectedAmbiguousTmdbId: null,
    }));

    setItems(editableItems);
    setSkipped(skippedFiles);
    setStep('review');

    // Kick off the dry-run preview in the background. Pass `editableItems`
    // directly — relying on the freshly-set `items` state would race with
    // React's async batching and see the previous (empty) array.
    void runPreview(editableItems);
  }

  async function runPreview(itemsToCheck: EditableItem[]): Promise<void> {
    if (itemsToCheck.length === 0) return;

    // Cancel any earlier preview (e.g. user picked folder twice in a row).
    previewAbortRef.current?.abort();
    setPreviewByRowId(new Map());
    setPreviewLoading(true);

    const ac = new AbortController();
    previewAbortRef.current = ac;

    // Index → rowId map for correlating server events back to local rows.
    // Server numbers items by their position in the request payload; we
    // need rowId so removing/reordering rows post-preview can't desync.
    const rowIdByIndex = itemsToCheck.map((i) => i.rowId);

    try {
      const res = await fetch('/api/movies/bulk-import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          items: itemsToCheck.map((i) => ({
            title: i.title.trim(),
            year: i.year,
          })),
        }),
      });

      // Preview is best-effort and fails silently: the dialog works without
      // it, the user just doesn't see "already in" badges.
      if (!res.ok || !res.body) {
        setPreviewLoading(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sep: number;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const parsed = parseSseBlock(block);
          if (!parsed) continue;
          if (parsed.event === 'done') continue;

          const r = parsed.data as {
            index: number;
            status: 'matched' | 'no-match' | 'failed' | 'ambiguous';
            tmdbId?: number;
            matchedTitle?: string;
            matchedYear?: number;
            matchConfidence?: 'high' | 'medium' | 'low';
            matchReason?: 'year mismatch' | 'title mismatch' | 'ambiguous' | 'tv fallback';
            alreadyIn?: 'nest' | 'wishlist' | null;
            candidates?: Array<{ tmdbId: number; title: string; year: number }>;
          };
          const rowId = rowIdByIndex[r.index];
          if (!rowId) continue;

          setPreviewByRowId((prev) => {
            const next = new Map(prev);
            next.set(rowId, {
              status: r.status,
              alreadyIn: r.alreadyIn ?? null,
              tmdbId: r.tmdbId,
              matchedTitle: r.matchedTitle,
              matchedYear: r.matchedYear,
              matchConfidence: r.matchConfidence,
              matchReason: r.matchReason,
              candidates: r.candidates,
            });
            return next;
          });

          // Uncheck rows the user almost certainly doesn't want as-is:
          // already in library (re-import is a no-op) and no-match (import
          // would only report no-match). The user can re-check either one.
          if (
            r.alreadyIn === 'nest' ||
            r.alreadyIn === 'wishlist' ||
            r.status === 'no-match'
          ) {
            setItems((prev) =>
              prev.map((it) =>
                it.rowId === rowId ? { ...it, selected: false } : it,
              ),
            );
          }
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      // Silent. Preview is optional context, not a hard requirement.
    } finally {
      setPreviewLoading(false);
      previewAbortRef.current = null;
    }
  }

  // ── Validation before submit ─────────────────────────────────────────────
  // The server enforces these too; checking here disables Import and shows
  // counts inline instead of round-tripping a 400. mediaType is always
  // 'movie', so only title and year are user-editable invariants.
  const selectedItems = useMemo(() => items.filter((i) => i.selected), [items]);
  const validSelected = useMemo(
    () =>
      selectedItems.filter((i) => {
        if (i.title.trim().length === 0) return false;
        if (
          i.year != null &&
          (!Number.isInteger(i.year) || i.year < 1888 || i.year > 2100)
        ) {
          return false;
        }
        // Ambiguous rows are blocked until the user picks a candidate:
        // silently taking the first one would defeat surfacing the ambiguity.
        const preview = previewByRowId.get(i.rowId);
        if (preview?.status === 'ambiguous' && i.selectedAmbiguousTmdbId == null) {
          return false;
        }
        return true;
      }),
    [selectedItems, previewByRowId],
  );

  async function handleImport() {
    if (validSelected.length === 0) return;
    if (validSelected.length > HARD_CAP) {
      toast({
        variant: 'destructive',
        title: 'Too many items selected',
        description: `Pick at most ${HARD_CAP} items per import. Currently selected: ${validSelected.length}.`,
      });
      return;
    }

    setStep('progress');
    setProgressLog([]);
    setProgressDone(0);
    setSummary(null);
    setImportError(null);

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      // In-flight preview must finish (or be aborted) before we send the
      // import — otherwise we'd skip TMDB cache reuse for half the items.
      previewAbortRef.current?.abort();

      const res = await fetch('/api/movies/bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          items: validSelected.map((i) => {
            // tmdbId: the user's pick on an ambiguous row, else the preview's
            // match, else none (the server does its own lookup - only when
            // the preview hasn't streamed back for this row yet). The matched
            // title + year go along so the progress log needs no second TMDB
            // fetch.
            const preview = previewByRowId.get(i.rowId);
            let tmdbId: number | undefined;
            let matchedTitle: string | undefined;
            let matchedYear: number | undefined;
            if (i.selectedAmbiguousTmdbId != null) {
              tmdbId = i.selectedAmbiguousTmdbId;
              const picked = preview?.candidates?.find(
                (c) => c.tmdbId === i.selectedAmbiguousTmdbId,
              );
              matchedTitle = picked?.title;
              matchedYear = picked?.year;
            } else {
              tmdbId = preview?.tmdbId;
              matchedTitle = preview?.matchedTitle;
              matchedYear = preview?.matchedYear;
            }
            return {
              title: i.title.trim(),
              year: i.year,
              destination: i.destination,
              tmdbId,
              matchedTitle,
              matchedYear,
            };
          }),
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      if (!res.body) {
        throw new Error('Server returned no body');
      }

      // Drain the SSE stream — split on `\n\n` per the SSE protocol; each
      // block is `event: <name>?\n` + `data: <json>\n`. The route emits one
      // anonymous event per item plus `event: done` at the end.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let titleByIndex = new Map<number, string>(
        validSelected.map((i, idx) => [idx, i.title]),
      );

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sep: number;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const parsed = parseSseBlock(block);
          if (!parsed) continue;
          if (parsed.event === 'done') {
            setSummary(parsed.data as ImportSummary);
            continue;
          }
          // Anonymous event = per-item result.
          const r = parsed.data as {
            index: number;
            status: ProgressEntry['status'];
            matchedTitle?: string;
            error?: string;
          };
          setProgressLog((prev) => [
            ...prev,
            {
              index: r.index,
              title: titleByIndex.get(r.index) ?? `Item ${r.index + 1}`,
              status: r.status,
              matchedTitle: r.matchedTitle,
              error: r.error,
            },
          ]);
          setProgressDone((d) => d + 1);
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        // User clicked Cancel — silent (we already reset state).
        return;
      }
      const message = err instanceof Error ? err.message : 'Unknown error';
      setImportError(message);
      toast({
        variant: 'destructive',
        title: 'Import failed',
        description: message,
      });
    } finally {
      abortRef.current = null;
    }
  }

  function handleExit() {
    // Confirm if cancelling mid-import — about to abort live work.
    if (step === 'progress' && summary == null && !importError) {
      const ok = window.confirm(
        'Import is still running. Cancel? Already-imported items stay in your library.',
      );
      if (!ok) return;
      abortRef.current?.abort();
    }
    if (summary) {
      // Refresh /nest /wishlist server data so newly-added items show up.
      router.refresh();
    }
    resetFlow();
    onExit?.();
  }

  return (
    <>
      {step === 'pick' && <Step1Pick onPick={handleFiles} />}
      {step === 'review' && (
        <Step2Review
          items={items}
          setItems={setItems}
          skipped={skipped}
          validSelected={validSelected.length}
          totalSelected={selectedItems.length}
          previewByRowId={previewByRowId}
          previewLoading={previewLoading}
          onCancel={handleExit}
          onImport={handleImport}
          onBack={() => setStep('pick')}
        />
      )}
      {step === 'progress' && (
        <Step3Progress
          total={validSelected.length}
          done={progressDone}
          log={progressLog}
          summary={summary}
          error={importError}
          onClose={handleExit}
        />
      )}
    </>
  );
}

// ── SSE block parser ─────────────────────────────────────────────────────────
// One block = lines split by `\n\n`. Within: optional `event: <name>`, then
// `data: <json>`. We don't support multi-line `data:` because the server
// emits one JSON per data line.
function parseSseBlock(block: string): { event: string | null; data: unknown } | null {
  let event: string | null = null;
  let data = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) event = line.slice(7);
    else if (line.startsWith('data: ')) data += line.slice(6);
  }
  if (!data) return null;
  try {
    return { event, data: JSON.parse(data) };
  } catch {
    return null;
  }
}

// Suppress the unused-`Check` warning while keeping the import in case the
// summary cell adopts a checkmark variant later.
void Check;
void X;
