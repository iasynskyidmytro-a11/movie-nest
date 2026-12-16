'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';
import { Loader2, AlertCircle, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { MovieFromSearch } from '@/types/movie';
import {
  ALL,
  TEXTLESS,
  type LangFilter,
  computeLanguageChipState,
  selectDefaultFilter,
  filterPostersByLang,
} from '@/lib/poster-picker-language';
import { PosterPickerTile } from '@/components/poster-picker-tile';
import { dropDuplicatePosters } from '@/lib/poster-dedupe';

// Per-user poster picker for /nest and /wishlist. Fetches
// `/api/media/{type}/{tmdbId}/posters` only on open; a pick PATCHes
// `/api/movies/[id]` with `posterPathOverride`, closes, and hands the updated
// item to `onSelected` so the parent patches its state without a refetch.
//
// Language chips: English, the title's original language and the browser
// locale, each only when TMDB has posters in it, plus Textless. When none of
// the three match, every language present is listed.

type PosterEntry = {
  filePath:    string;
  iso639_1:    string | null;
  width:       number | null;
  height:      number | null;
  voteAverage: number | null;
  voteCount:   number | null;
  // Fingerprint, for hiding re-uploads of one poster (lib/poster-dedupe.ts).
  hash?:       string;
  rgb?:        [number, number, number];
};

export type PosterPickerModalProps = {
  open:              boolean;
  onOpenChange:      (open: boolean) => void;
  tmdbId:            number;
  mediaType:         'movie' | 'tv';
  // Synthetic library id (`tmdb-{type}-{id}`) used by PATCH /api/movies/[id].
  libraryId:         string;
  // The poster the parent shows now (override or default), marked with a
  // check in the grid.
  currentPosterPath: string | null;
  // ISO 639-1 code of the title's original language; adds its chip (e.g.
  // JA). May be missing from the catalog row.
  originalLanguage?: string | null;
  // Called after PATCH succeeds with the full updated item; the modal then
  // closes.
  onSelected:        (updated: MovieFromSearch) => void;
};

export function PosterPickerModal({
  open,
  onOpenChange,
  tmdbId,
  mediaType,
  libraryId,
  currentPosterPath,
  originalLanguage,
  onSelected,
}: PosterPickerModalProps) {
  const [rawPosters, setRawPosters] = useState<PosterEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [filter, setFilter]   = useState<LangFilter>(ALL);
  // Sentinel `__reset__` marks the "Reset to default" action so the
  // button can show its own spinner without competing with grid tiles.
  const [savingPath, setSavingPath] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/media/${mediaType}/${tmdbId}/posters`)
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        return res.json() as Promise<{ posters: PosterEntry[] }>;
      })
      .then((data) => {
        if (cancelled) return;
        setRawPosters(data.posters ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unknown error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, tmdbId, mediaType]);

  // Re-uploads of one poster are hidden, keeping the one the title shows now
  // (lib/poster-dedupe.ts): TMDb keeps every upload, so a popular title would
  // show one poster up to seven times. Everything below works on this list.
  const posters = useMemo(
    () => dropDuplicatePosters(rawPosters, currentPosterPath),
    [rawPosters, currentPosterPath],
  );

  // Chips: EN -> original -> browser, intersected with what TMDB returned
  // (lib/poster-picker-language.ts). Memoized so the chip array stays
  // referentially stable.
  const { langs, langCount, hasTextless } = useMemo(
    () => computeLanguageChipState(posters, originalLanguage),
    [posters, originalLanguage],
  );

  // Default the chip on each open to the first candidate (typically EN).
  // Reset on a fresh open or when posters / originalLanguage change so a
  // re-open on a different title picks the right default for that title.
  useEffect(() => {
    if (!open || posters.length === 0) return;
    setFilter(selectDefaultFilter({ langs, langCount, hasTextless }));
    // eslint sees `langs` / `langCount` / `hasTextless` as deps but they're
    // memoized off posters/originalLanguage already; listing those drivers
    // matches the upstream effect's intent without churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, posters, originalLanguage]);

  const filtered = filterPostersByLang(posters, filter);

  // The parent passes `onSelected` / `onOpenChange` as inline lambdas. Refs
  // keep `handleSelect` stable, so the memoized tiles skip re-render when
  // another tile's `savingPath` flips. Refs update in an effect, not during
  // render.
  const onSelectedRef    = useRef(onSelected);
  const onOpenChangeRef  = useRef(onOpenChange);
  useEffect(() => { onSelectedRef.current   = onSelected;   }, [onSelected]);
  useEffect(() => { onOpenChangeRef.current = onOpenChange; }, [onOpenChange]);

  const handleSelect = useCallback(
    async (filePath: string | null): Promise<void> => {
      setSavingPath(filePath ?? '__reset__');
      try {
        const res = await fetch(`/api/movies/${libraryId}`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ posterPathOverride: filePath }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const updated = await res.json() as MovieFromSearch;
        onSelectedRef.current(updated);
        onOpenChangeRef.current(false);
      } catch (err) {
        console.error('[PosterPicker] PATCH failed:', err);
        // No toast: failure is rare (server-side validation or network);
        // re-clicking will retry. Keeping the modal open lets the user
        // try again without re-opening from scratch.
      } finally {
        setSavingPath(null);
      }
    },
    // Stable across renders — refs absorb the parent-prop churn; only
    // the truly request-shaping inputs are real deps. State setter
    // (`setSavingPath`) is stable per the useState contract.
    [libraryId],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-[1200px] [@media(max-height:1080px)]:max-w-[1230px] [@media(min-width:1780px)_and_(min-height:1530px)]:max-w-[1320px] h-[85vh] [@media(max-height:1080px)]:h-[calc(85vh+280px)] [@media(min-width:1780px)_and_(min-height:1530px)]:h-[74.2vh] p-0 overflow-hidden bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700 flex flex-col">
        <div className="px-6 pt-6 pb-4 border-b border-gray-200 dark:border-zinc-800">
          <DialogTitle className="text-xl font-bold text-gray-900 dark:text-zinc-100">
            Choose a poster
          </DialogTitle>
          <p className="mt-1 text-xs text-gray-500 dark:text-zinc-500">
            Pick any TMDB poster as your personal display for this title.
          </p>
          {!loading && !error && posters.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {langs.map((lng) => {
                const count = langCount.get(lng) ?? 0;
                return (
                  <Chip key={lng} active={filter === lng} onClick={() => setFilter(lng)}>
                    {lng.toUpperCase()} ({count})
                  </Chip>
                );
              })}
              {hasTextless && (
                <Chip active={filter === TEXTLESS} onClick={() => setFilter(TEXTLESS)}>
                  Textless ({posters.filter((p) => p.iso639_1 === null).length})
                </Chip>
              )}
              <Button
                variant="outline"
                size="sm"
                className="ml-auto text-gray-600 dark:text-zinc-400"
                onClick={() => { void handleSelect(null); }}
                disabled={savingPath === '__reset__'}
              >
                {savingPath === '__reset__'
                  ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  : <RotateCcw className="w-3.5 h-3.5 mr-1.5" />}
                Reset to default
              </Button>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 [scrollbar-gutter:stable]">
          {loading && (
            <div className="h-full flex items-center justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-indigo-600 dark:text-amber-400" />
            </div>
          )}
          {!loading && error && (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-center">
              <AlertCircle className="w-8 h-8 text-red-500" />
              <p className="text-sm text-gray-700 dark:text-zinc-300">Failed to load posters.</p>
              <p className="text-xs text-gray-500 dark:text-zinc-500">{error}</p>
            </div>
          )}
          {!loading && !error && posters.length === 0 && (
            <div className="h-full flex items-center justify-center">
              <p className="text-sm text-gray-500 dark:text-zinc-400">
                No alternative posters available for this title.
              </p>
            </div>
          )}
          {!loading && !error && posters.length > 0 && filtered.length === 0 && (
            <div className="h-full flex items-center justify-center">
              <p className="text-sm text-gray-500 dark:text-zinc-400">
                No posters match the selected filter.
              </p>
            </div>
          )}
          {!loading && !error && filtered.length > 0 && (
            <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {filtered.map((p) => (
                <PosterPickerTile
                  key={p.filePath}
                  filePath={p.filePath}
                  iso639_1={p.iso639_1}
                  isCurrent={p.filePath === currentPosterPath}
                  isSaving={savingPath === p.filePath}
                  onSelect={handleSelect}
                />
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Chip({ active, onClick, children }: {
  active:   boolean;
  onClick:  () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
        active
          ? 'bg-indigo-700 text-white dark:bg-amber-400 dark:text-black'
          : 'bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 hover:bg-gray-200 dark:hover:bg-zinc-700'
      }`}
    >
      {children}
    </button>
  );
}
