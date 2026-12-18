'use client';

import { useEffect, useRef } from 'react';
import {
  FolderUp,
  Info,
  ListChecks,
  CloudUpload,
  ArrowRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';

// ── Step 1: Pick folder ──────────────────────────────────────────────────────

export function Step1Pick({ onPick }: { onPick: (files: FileList) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  // True between the button click and `change` / `cancel`. A `cancel` while
  // pending means the user dismissed the picker OR the browser dropped an
  // empty-folder pick: Chrome / Edge fire NO change for a folder with zero
  // files, so cancel is the only signal. Both get a toast.
  const pickerPendingRef = useRef(false);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    // `webkitdirectory` is a non-standard attribute (no React typing) — we
    // poke it on with a ref + setAttribute so TS doesn't complain. Supported
    // in Chrome, Edge, Firefox, Safari for desktop folder picking.
    el.setAttribute('webkitdirectory', '');
    el.setAttribute('directory', '');

    // Native `cancel` event on file inputs (Chrome 113+, Firefox 91+,
    // Safari 16.4+). React 18 doesn't expose it as `onCancel` for inputs,
    // so wire it imperatively. Guarded by `pickerPendingRef` so a stale
    // event from an unrelated source can't toast.
    const onCancel = () => {
      if (!pickerPendingRef.current) return;
      pickerPendingRef.current = false;
      toast({
        variant: 'destructive',
        title: 'No importable movie files found',
        description:
          'No folder was selected, or the folder is empty. Pick a folder containing video files.',
      });
    };
    el.addEventListener('cancel', onCancel);
    return () => el.removeEventListener('cancel', onCancel);
  }, []);

  return (
    // The extra bottom padding (192px) shifts the centered block up, keeping
    // the visual weight in the upper half of the dialog.
    <div className="flex-1 flex flex-col items-center justify-center [@media(max-height:1080px)]:justify-start px-8 pt-8 pb-[12rem] gap-12 text-center">
      {/* All three steps use the accent palette: they show the whole path
          ahead, not "current vs done". Arrows point down on narrow screens. */}
      <ol className="flex flex-col md:flex-row items-stretch justify-center gap-3 md:gap-0 w-full">
        <PathStep
          number={1}
          icon={<FolderUp className="w-7 h-7" />}
          title="Pick folder"
          description="Choose your collection folder. Files stay on your device."
        />
        <PathArrow />
        <PathStep
          number={2}
          icon={<ListChecks className="w-7 h-7" />}
          title="Verify items"
          description="Review parsed titles, fix names, pick Nest or Planned."
        />
        <PathArrow />
        <PathStep
          number={3}
          icon={<CloudUpload className="w-7 h-7" />}
          title="Import"
          description="Watch live as titles match TMDB and save to your library."
        />
      </ol>

      {/* Naming rules: typography only, no card chrome. */}
      <div className="w-fit max-w-full text-left">
        <p className="text-base font-bold uppercase tracking-wider text-gray-900 dark:text-white mb-5 text-center">
          File naming requirements
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-6">
          <div className="space-y-5">
            <div>
              <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mb-1.5">
                Blu-ray / DVD folders
              </p>
              <p className="font-mono text-sm font-bold text-gray-900 dark:text-white">
                Title (Year)/BDMV/…
              </p>
              <p className="font-mono text-sm font-bold text-gray-900 dark:text-white">
                Title (Year)/VIDEO_TS/…
              </p>
              <p className="text-xs text-gray-900 dark:text-white mt-1 leading-snug">
                4-digit year required on the parent folder
              </p>
            </div>

            <div>
              <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mb-1.5">
                Movies
              </p>
              <p className="font-mono text-sm font-bold text-gray-900 dark:text-white">
                Title (Year).ext
              </p>
              <p className="text-xs text-gray-900 dark:text-white mt-1 leading-snug">
                4-digit year required
              </p>
            </div>
          </div>

          <div>
            <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mb-1.5">
              Works with
            </p>
            <ul className="font-mono text-sm leading-tight text-gray-700 dark:text-zinc-300 space-y-1">
              <li>• <code>The Dark Knight (2008).mkv</code></li>
              <li>• <code>Interstellar (2014)/BDMV/...</code> <span className="not-italic font-sans text-gray-500 dark:text-zinc-500">→ Blu-ray disc</span></li>
              <li>• <code>Avengers (2010)/VIDEO_TS/...</code> <span className="not-italic font-sans text-gray-500 dark:text-zinc-500">→ DVD disc</span></li>
            </ul>

            <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mt-5 mb-1.5">
              Off-pattern names
            </p>
            {/* `max-w-[22rem]` ≈ the width of the <ul> above, so this text
                wraps inside the same column instead of widening the grid. */}
            <p className="text-xs text-gray-700 dark:text-zinc-300 leading-snug max-w-[22rem]">
              Files that don&rsquo;t match the patterns above can still be
              imported, but the matching process may be less reliable. For
              consistent results, rename them using the format:{' '}
              <code className="font-mono text-gray-900 dark:text-white">Title (Year).ext</code>.
            </p>
          </div>
        </div>

        {/* Folder import is movie-only: episode-like files (`S01E01.mkv`) are
            skipped, so series go through Search. */}
        <p className="mt-6 text-base text-orange-600 dark:text-orange-400 leading-snug text-center">
          <span className="font-bold">TV series are not supported by folder import.</span>{' '}
          Add series manually through Search.
        </p>
      </div>

      <div className="flex items-start gap-2 max-w-xl text-sm text-gray-600 dark:text-zinc-400 leading-snug">
        <Info className="w-4 h-4 text-indigo-700 dark:text-amber-400 shrink-0 mt-0.5" />
        <p>
          <span className="font-bold text-gray-900 dark:text-white">Up to 500 entries per import.</span>{' '}
          One movie = 1 entry.
        </p>
      </div>

      <Button
        size="lg"
        onClick={() => {
          // Mark "picker pending" so a subsequent `cancel` (user dismissed
          // OR browser silently dropped an empty-folder pick) can toast.
          pickerPendingRef.current = true;
          inputRef.current?.click();
        }}
        className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-300 font-bold uppercase tracking-wide shadow-md ring-2 ring-indigo-200 dark:ring-amber-400/30"
      >
        <FolderUp className="w-4 h-4 mr-2" />
        Choose folder…
      </Button>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          // change fired = picker resolved with a selection (even if
          // FileList ends up empty in some browsers). Clear the pending
          // flag so the cancel handler stays a no-op for this round.
          pickerPendingRef.current = false;
          if (e.target.files) {
            onPick(e.target.files);
          }
          // Allow re-picking the same folder by clearing the input value.
          e.target.value = '';
        }}
      />
    </div>
  );
}

// ── Path-step visualization (used in Step 1 hero) ────────────────────────────

function PathStep({
  number,
  icon,
  title,
  description,
}: {
  number: number;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <li className="flex-1 flex max-w-xs">
      {/* Thin border only, matching the File naming block below. `flex-1` on
          the parent + `w-full` here make all cards equal width. */}
      <div className="w-full flex flex-col items-center text-center p-5 rounded-xl border border-gray-200 dark:border-zinc-800">
        <div className="relative inline-flex items-center justify-center w-16 h-16 rounded-full mb-3 bg-indigo-700 text-white dark:bg-amber-400 dark:text-black shadow-md ring-4 ring-indigo-200 dark:ring-amber-400/30">
          {icon}
          <span className="absolute -top-1.5 -right-1.5 inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold tabular-nums bg-white text-indigo-700 dark:bg-zinc-900 dark:text-amber-400 ring-2 ring-indigo-700 dark:ring-amber-400">
            {number}
          </span>
        </div>
        <p className="text-base font-bold text-gray-900 dark:text-white">
          {title}
        </p>
        <p className="text-sm mt-2 leading-relaxed text-gray-600 dark:text-zinc-400">
          {description}
        </p>
      </div>
    </li>
  );
}

function PathArrow() {
  // Centered on the whole card, not on the icon: the card extends below the
  // icon, so a top-pinned arrow would float above its center.
  return (
    <li
      aria-hidden
      className="shrink-0 flex items-center justify-center px-1"
    >
      <ArrowRight className="w-5 h-5 text-indigo-700 dark:text-amber-400 rotate-90 md:rotate-0" />
    </li>
  );
}
