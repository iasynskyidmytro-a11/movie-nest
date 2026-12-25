'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  SUPPORTED_DECADES,
  decadeLabel,
  type Decade,
} from '@/lib/decade';

// TV decade picker: looks like YearPicker but steps through the fixed
// SUPPORTED_DECADES list instead of free input, since series rank per decade.
// Disabled (All-Time mode): muted, label blank.

export function DecadePicker({
  decade,
  onChange,
  disabled = false,
}: {
  decade:    Decade;
  onChange:  (decade: Decade) => void;
  disabled?: boolean;
}) {
  const currentIndex = SUPPORTED_DECADES.indexOf(decade);
  // Defensive: caller may pass a decade not in the supported list (e.g.,
  // hydration-time URL param tampering). Treat as "no decade picked" —
  // chevrons stay disabled, label blank.
  const validIndex = currentIndex >= 0 ? currentIndex : -1;

  const canPrev = !disabled && validIndex > 0;
  const canNext = !disabled && validIndex >= 0 && validIndex < SUPPORTED_DECADES.length - 1;

  function step(direction: -1 | 1): void {
    if (disabled || validIndex < 0) return;
    const nextIndex = validIndex + direction;
    if (nextIndex < 0 || nextIndex >= SUPPORTED_DECADES.length) return;
    onChange(SUPPORTED_DECADES[nextIndex]);
  }

  const display = disabled || validIndex < 0 ? '' : decadeLabel(decade);

  return (
    <div
      className={
        'inline-flex items-center gap-1 rounded-lg border border-gray-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/60 backdrop-blur-sm shadow-sm p-1 transition-opacity duration-150 ' +
        (disabled ? 'opacity-40 cursor-not-allowed' : '')
      }
      aria-disabled={disabled || undefined}
    >
      <button
        type="button"
        onClick={() => step(-1)}
        disabled={!canPrev}
        title={disabled ? 'Switch to "Decade" mode to enable' : 'Previous decade'}
        aria-label="Previous decade"
        className="inline-flex items-center justify-center w-8 h-8 rounded-md text-indigo-700 dark:text-amber-400 hover:bg-indigo-50 dark:hover:bg-amber-400/10 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>
      <div
        aria-label="Decade"
        className="w-20 text-center text-lg font-bold tabular-nums text-gray-900 dark:text-white select-none"
      >
        {display}
      </div>
      <button
        type="button"
        onClick={() => step(1)}
        disabled={!canNext}
        title={disabled ? 'Switch to "Decade" mode to enable' : 'Next decade'}
        aria-label="Next decade"
        className="inline-flex items-center justify-center w-8 h-8 rounded-md text-indigo-700 dark:text-amber-400 hover:bg-indigo-50 dark:hover:bg-amber-400/10 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  );
}
