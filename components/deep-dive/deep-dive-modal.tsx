'use client';

import { useEffect, useState } from 'react';
import { ArrowLeft, Loader2, AlertCircle } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { DeepDiveCollectionContent } from '@/components/deep-dive/deep-dive-collection-content';
import { DeepDiveMovieContent } from '@/components/deep-dive/deep-dive-movie-content';
import { DeepDiveRankingContent } from '@/components/deep-dive/deep-dive-ranking-content';
import { DeepDiveRecommendationsContent } from '@/components/deep-dive/deep-dive-recommendations-content';
import type { CollectionPayload } from '@/types/collection';
import type { RecommendationsPayload } from '@/types/recommendations';
import type { MovieFromSearch } from '@/types/movie';
import type { TopByYearResponse } from '@/components/top-movies/top-movie-card';

// Global deep-dive modal shell: navigation (via DeepDiveContext) and data
// fetching for the current entry. A fetched payload is cached on the stack
// entry itself (`replaceCurrent`), so Back lands on loaded content with no
// refetch; loading and error states are per-fetch and stay local. Each kind
// has its own fetch effect, which clears its state when another kind is on
// top, so Back never paints stale state from the previous layer.
//
// Cache invariants:
//   - An effect skips the fetch when the entry already has `resolvedData`.
//   - On resolve, the updater inside replaceCurrent re-checks the entry's
//     identity against the values the fetch started with and returns the
//     entry unchanged on a mismatch (another entry pushed mid-flight). The
//     effect's `cancelled` flag is the first guard, this the second.
//
// The Back button sits just left of the built-in close button on the same
// centre line; its right offset follows the close button's
// (`closeClassName`), so a change to one needs the other.

export function DeepDiveModal() {
  const { stack, current, isOpen, pop, clear, replaceCurrent } = useDeepDive();

  // ─── Identity of the entry on top of the stack, as plain values ───────────
  // The fetch effects below depend on these, not on `current`: `current` is
  // a new object after every replaceCurrent() (how a payload is attached),
  // so depending on it would re-run the effect that has just completed.
  // Naming the values lets the dependency lists be checked statically.
  const currentKind              = current?.kind;
  const currentResolvedData      = current?.resolvedData;
  const collectionId             = current?.kind === 'collection'      ? current.id        : null;
  const movieId                  = current?.kind === 'movie'           ? current.id        : null;
  const movieMediaType           = current?.kind === 'movie'           ? current.mediaType : null;
  const rankingYear              = current?.kind === 'topByYear'       ? current.year      : null;
  const rankingSort              = current?.kind === 'topByYear'       ? current.sort      : null;
  const rankingDecade            = current?.kind === 'topByDecade'     ? current.decade    : null;
  const recommendationsId        = current?.kind === 'recommendations' ? current.id        : null;
  const recommendationsMediaType = current?.kind === 'recommendations' ? current.mediaType : null;

  // ─── Collection loading/error (data lives on entry.resolvedData) ──────────
  const [collectionLoading, setCollectionLoading] = useState(false);
  const [collectionError,   setCollectionError]   = useState<string | null>(null);

  useEffect(() => {
    if (currentKind !== 'collection' || collectionId === null) {
      setCollectionLoading(false);
      setCollectionError(null);
      return;
    }
    // Cache hit — entry already has resolvedData, render uses it
    // directly, no spinner, no network.
    if (currentResolvedData) {
      setCollectionLoading(false);
      setCollectionError(null);
      return;
    }
    let cancelled = false;
    setCollectionLoading(true);
    setCollectionError(null);

    // Snapshot the entry's identity at fetch-start so the resolve
    // handler can verify the user didn't navigate to a different
    // entry mid-flight.
    const fetchKind = currentKind;
    const fetchId   = collectionId;

    (async () => {
      try {
        const res = await fetch(`/api/collections/${fetchId}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as CollectionPayload;
        if (cancelled) return;
        replaceCurrent(function attachCollectionPayload(entry) {
          if (entry.kind !== fetchKind || entry.id !== fetchId) return entry;
          return { ...entry, resolvedData: payload };
        });
      } catch (err) {
        if (cancelled) return;
        setCollectionError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        if (!cancelled) setCollectionLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [currentKind, collectionId, currentResolvedData, replaceCurrent]);

  // ─── Movie loading/error (data lives on entry.resolvedData) ───────────────
  const [movieLoading, setMovieLoading] = useState(false);
  const [movieError,   setMovieError]   = useState<string | null>(null);

  useEffect(() => {
    if (currentKind !== 'movie' || movieId === null || movieMediaType === null) {
      setMovieLoading(false);
      setMovieError(null);
      return;
    }
    if (currentResolvedData) {
      setMovieLoading(false);
      setMovieError(null);
      return;
    }
    let cancelled = false;
    setMovieLoading(true);
    setMovieError(null);

    // No `fetchKind`: the kind is always 'movie' in this effect (gated above).
    const fetchId        = movieId;
    const fetchMediaType = movieMediaType;

    (async () => {
      try {
        const res = await fetch(`/api/media/${fetchMediaType}/${fetchId}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as MovieFromSearch;
        if (cancelled) return;
        replaceCurrent(function attachMoviePayload(entry) {
          // Composite identity guard: kind 'movie' covers both movie and tv,
          // so without the mediaType check a fast push of tv/123 over an
          // in-flight movie/123 fetch could land the movie payload on the
          // tv entry if the `cancelled` flag ever missed the race.
          if (entry.kind !== 'movie') return entry;
          if (entry.id !== fetchId || entry.mediaType !== fetchMediaType) return entry;
          return { ...entry, resolvedData: payload };
        });
      } catch (err) {
        if (cancelled) return;
        setMovieError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        if (!cancelled) setMovieLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [currentKind, movieId, movieMediaType, currentResolvedData, replaceCurrent]);

  // ─── Ranking loading/error (data lives on entry.resolvedData) ─────────────
  // One effect for `topByYear` and `topByDecade`: only the URL and the
  // identity field the resolve guard checks differ. A sort flip
  // (replaceCurrent clearing resolvedData) re-runs it with the new sort.
  const [rankingLoading, setRankingLoading] = useState(false);
  const [rankingError,   setRankingError]   = useState<string | null>(null);

  useEffect(() => {
    if (currentKind !== 'topByYear' && currentKind !== 'topByDecade') {
      setRankingLoading(false);
      setRankingError(null);
      return;
    }
    if (currentResolvedData) {
      setRankingLoading(false);
      setRankingError(null);
      return;
    }
    let cancelled = false;
    setRankingLoading(true);
    setRankingError(null);

    // Identity at fetch-start, for the resolve guard: year+sort (movies) or
    // decade (tv) are all the axes that affect the URL.
    const fetchKind   = currentKind;
    const fetchYear   = rankingYear;
    const fetchSort   = rankingSort;
    const fetchDecade = rankingDecade;

    const url = fetchKind === 'topByYear'
      ? `/api/movies/top-by-year?year=${encodeURIComponent(fetchYear!)}&sort=${fetchSort!}`
      : `/api/series/top-by-decade?decade=${encodeURIComponent(fetchDecade!)}`;

    (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const payload = (await res.json()) as TopByYearResponse;
        if (cancelled) return;
        replaceCurrent(function attachRankingPayload(entry) {
          // Identity guard against another ranking entry pushed mid-flight.
          // A mismatch returns the entry unchanged (no-op -> setStack skips churn).
          if (entry.kind !== fetchKind) return entry;
          if (entry.kind === 'topByYear') {
            if (entry.year !== fetchYear || entry.sort !== fetchSort) return entry;
          } else if (entry.kind === 'topByDecade') {
            if (entry.decade !== fetchDecade) return entry;
          }
          return { ...entry, resolvedData: payload };
        });
      } catch (err) {
        if (cancelled) return;
        setRankingError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        if (!cancelled) setRankingLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [currentKind, rankingYear, rankingSort, rankingDecade, currentResolvedData, replaceCurrent]);

  // ─── Recommendations loading/error (data lives on entry.resolvedData) ─────
  // Same shape as the movie effect below/above: identity here is the
  // COMPOSITE (id, mediaType) of the SOURCE title, because TMDb's movie and
  // tv id spaces overlap and a numerically equal id can name both.
  const [recommendationsLoading, setRecommendationsLoading] = useState(false);
  const [recommendationsError,   setRecommendationsError]   = useState<string | null>(null);

  useEffect(() => {
    if (currentKind !== 'recommendations' || recommendationsId === null || recommendationsMediaType === null) {
      setRecommendationsLoading(false);
      setRecommendationsError(null);
      return;
    }
    if (currentResolvedData) {
      setRecommendationsLoading(false);
      setRecommendationsError(null);
      return;
    }
    let cancelled = false;
    setRecommendationsLoading(true);
    setRecommendationsError(null);

    const fetchId        = recommendationsId;
    const fetchMediaType = recommendationsMediaType;

    (async () => {
      try {
        const res = await fetch(`/api/media/${fetchMediaType}/${fetchId}/recommendations`);
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const payload = (await res.json()) as RecommendationsPayload;
        if (cancelled) return;
        replaceCurrent(function attachRecommendationsPayload(entry) {
          if (entry.kind !== 'recommendations') return entry;
          if (entry.id !== fetchId || entry.mediaType !== fetchMediaType) return entry;
          return { ...entry, resolvedData: payload };
        });
      } catch (err) {
        if (cancelled) return;
        setRecommendationsError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        if (!cancelled) setRecommendationsLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [currentKind, recommendationsId, recommendationsMediaType, currentResolvedData, replaceCurrent]);

  if (!isOpen || !current) return null;

  function handleOpenChange(next: boolean) {
    // ESC, backdrop click and the close button all land here. clear() drops
    // the whole stack with every cached payload; Back is the one-level
    // alternative that keeps the caches.
    if (!next) clear();
  }

  const a11yTitle =
    current.kind === 'movie'           ? 'Movie details'
  : current.kind === 'collection'      ? 'Collection details'
  : current.kind === 'recommendations' ? `Titles similar to ${current.title}`
  : current.kind === 'topByYear'       ? `Top movies of ${current.year}`
  :                                      `Top series of ${current.decade}s`;
  const showBack  = stack.length > 1;

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        className="w-[95vw] max-w-[1400px] [@media(max-height:1080px)]:max-w-[1430px] [@media(min-width:1780px)_and_(min-height:1530px)]:max-w-[1540px] h-[85vh] [@media(max-height:1080px)]:h-[calc(85vh+280px)] [@media(min-width:1780px)_and_(min-height:1530px)]:h-[74.2vh] p-0 overflow-hidden bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700 flex flex-col"
        closeClassName="[@media(max-height:1080px)]:!right-7"
      >
        <div className="relative flex items-center px-6 py-3 border-b border-gray-200 dark:border-zinc-800 min-h-[52px]">
          <DialogTitle className="sr-only">{a11yTitle}</DialogTitle>
          {showBack && (
            <Button
              size="sm"
              onClick={() => pop()}
              className="absolute top-2 right-14 [@media(max-height:1080px)]:right-[68px] h-8 bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-300"
            >
              <ArrowLeft className="w-4 h-4 mr-1.5" />
              Back
            </Button>
          )}
        </div>

        <div className="flex-1 overflow-hidden">
          {current.kind === 'collection' ? (
            collectionLoading ? (
              <div className="h-full flex items-center justify-center">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-600 dark:text-amber-400" />
              </div>
            ) : collectionError ? (
              <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-6">
                <AlertCircle className="w-8 h-8 text-red-500" />
                <p className="text-sm text-gray-700 dark:text-zinc-300">Failed to load collection</p>
                <p className="text-xs text-gray-500 dark:text-zinc-500">{collectionError}</p>
              </div>
            ) : current.resolvedData ? (
              <DeepDiveCollectionContent data={current.resolvedData} />
            ) : null
          ) : current.kind === 'recommendations' ? (
            recommendationsLoading ? (
              <div className="h-full flex items-center justify-center">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-600 dark:text-amber-400" />
              </div>
            ) : recommendationsError ? (
              <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-6">
                <AlertCircle className="w-8 h-8 text-red-500" />
                <p className="text-sm text-gray-700 dark:text-zinc-300">
                  Failed to load recommendations
                </p>
                <p className="text-xs text-gray-500 dark:text-zinc-500">{recommendationsError}</p>
              </div>
            ) : current.resolvedData ? (
              <DeepDiveRecommendationsContent data={current.resolvedData} />
            ) : null
          ) : current.kind === 'movie' ? (
            movieLoading ? (
              <div className="h-full flex items-center justify-center">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-600 dark:text-amber-400" />
              </div>
            ) : movieError ? (
              <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-6">
                <AlertCircle className="w-8 h-8 text-red-500" />
                <p className="text-sm text-gray-700 dark:text-zinc-300">Failed to load movie</p>
                <p className="text-xs text-gray-500 dark:text-zinc-500">{movieError}</p>
              </div>
            ) : current.resolvedData ? (
              <DeepDiveMovieContent
                data={current.resolvedData}
                initialStatus={current.initialStatus}
              />
            ) : null
          ) : (
            // current.kind === 'topByYear' | 'topByDecade'
            rankingLoading ? (
              <div className="h-full flex items-center justify-center">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-600 dark:text-amber-400" />
              </div>
            ) : rankingError ? (
              <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-6">
                <AlertCircle className="w-8 h-8 text-red-500" />
                <p className="text-sm text-gray-700 dark:text-zinc-300">
                  {current.kind === 'topByYear'
                    ? `Failed to load top movies for ${current.year}.`
                    : `Failed to load top series for ${current.decade}s.`}
                </p>
                <p className="text-xs text-gray-500 dark:text-zinc-500">{rankingError}</p>
              </div>
            ) : current.resolvedData ? (
              <DeepDiveRankingContent
                entry={current}
                data={current.resolvedData}
              />
            ) : null
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
