'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';
import { Loader2, AlertCircle, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  TEXTLESS,
  type LangFilter,
  computeLanguageChipState,
  selectDefaultFilter,
  filterPostersByLang,
} from '@/lib/poster-picker-language';
import { PosterPickerTile } from '@/components/poster-picker-tile';

// Per-user franchise poster picker. A sibling of the movie/series picker
// (`components/poster-picker-modal.tsx`) with the same chrome, chips,
// filtering and states; it differs in wording, endpoints and `onSelected`,
// which gets only a `posterPath` because the franchise PATCH returns just
// the effective path.

type PosterEntry = {
  filePath:    string;
  iso639_1:    string | null;
  width:       number | null;
  height:      number | null;
  voteAverage: number | null;
  voteCount:   number | null;
};

export type FranchisePosterPickerModalProps = {
  open:              boolean;
  onOpenChange:      (open: boolean) => void;
  collectionId:      number;
  // Currently-displayed poster on the parent surface — drives the
  // emerald check overlay on the matching tile. May be the user's
  // existing override OR the cached default; the picker doesn't care.
  currentPosterPath: string | null;
  // Called after the PATCH succeeds with the new effective posterPath (the
  // override, or the cached MovieCollection.posterPath after a reset), so
  // the parent updates without a refetch. The modal then closes.
  onSelected:        (nextPosterPath: string | null) => void;
};

export function FranchisePosterPickerModal({
  open,
  onOpenChange,
  collectionId,
  currentPosterPath,
  onSelected,
}: FranchisePosterPickerModalProps) {
  const [posters, setPosters] = useState<PosterEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [filter, setFilter]   = useState<LangFilter>(TEXTLESS);
  // Sentinel `__reset__` marks the "Reset to default" action so the
  // button can show its own spinner without competing with grid tiles.
  const [savingPath, setSavingPath] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/collections/${collectionId}/posters`)
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        return res.json() as Promise<{ posters: PosterEntry[] }>;
      })
      .then((data) => {
        if (cancelled) return;
        setPosters(data.posters ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unknown error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, collectionId]);

  // Franchises don't have a single original language; pass null and
  // let the shared helper degrade to `[EN, browserLang]` ∩ present,
  // with the alphabetical fallback as the safety net.
  const { langs, langCount, hasTextless } = useMemo(
    () => computeLanguageChipState(posters, null),
    [posters],
  );

  useEffect(() => {
    if (!open || posters.length === 0) return;
    setFilter(selectDefaultFilter({ langs, langCount, hasTextless }));
    // Same effect-dep pattern as the movie picker — the memoized chip
    // state is keyed off `posters` already, so listing posters as the
    // dep is sufficient and avoids the array-identity churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, posters]);

  const filtered = filterPostersByLang(posters, filter);

  // `onSelected` / `onOpenChange` are inline lambdas from the parent, new on
  // every render. Holding them in refs keeps `handleSelect` stable, so the
  // memoized `PosterPickerTile`s skip re-rendering when another tile's
  // `savingPath` flips. The refs are updated in an effect, not during render
  // (strict and concurrent rendering).
  const onSelectedRef    = useRef(onSelected);
  const onOpenChangeRef  = useRef(onOpenChange);
  useEffect(() => { onSelectedRef.current   = onSelected;   }, [onSelected]);
  useEffect(() => { onOpenChangeRef.current = onOpenChange; }, [onOpenChange]);

  const handleSelect = useCallback(
    async (filePath: string | null): Promise<void> => {
      setSavingPath(filePath ?? '__reset__');
      try {
        const res = await fetch(`/api/collections/${collectionId}/poster-override`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ posterPath: filePath }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const updated = await res.json() as { posterPath: string | null };
        onSelectedRef.current(updated.posterPath);
        onOpenChangeRef.current(false);
      } catch (err) {
        console.error('[FranchisePosterPicker] PATCH failed:', err);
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
    [collectionId],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-[1200px] [@media(max-height:1080px)]:max-w-[1230px] [@media(min-width:1780px)_and_(min-height:1530px)]:max-w-[1320px] h-[85vh] [@media(max-height:1080px)]:h-[calc(85vh+280px)] [@media(min-width:1780px)_and_(min-height:1530px)]:h-[74.2vh] p-0 overflow-hidden bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700 flex flex-col">
        <div className="px-6 pt-6 pb-4 border-b border-gray-200 dark:border-zinc-800">
          <DialogTitle className="text-xl font-bold text-gray-900 dark:text-zinc-100">
            Choose a poster
          </DialogTitle>
          <p className="mt-1 text-xs text-gray-500 dark:text-zinc-500">
            Pick any TMDB poster as your personal display for this franchise.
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
                No alternative posters available for this franchise.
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
