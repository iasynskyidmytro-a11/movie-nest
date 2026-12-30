'use client';

import { useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { ToastAction } from '@/components/ui/toast';
import { DiscoverTrending } from '@/components/discover-trending';
import { MovieCardWithStatus, fallbackStatusFromArrays } from '@/components/movie-card-with-status';
import type { MovieFromSearch } from '@/types/movie';
import type { MediaSearchHit, SearchResponse } from '@/lib/media-search';
import { readApiError } from '@/lib/api-error';
import { parseLibraryId } from '@/lib/library-id';
import { leaveThroughSessionExpired, SESSION_REFUSED_MESSAGE } from '@/lib/log-out';
import { toast } from "@/hooks/use-toast";
import { useLibraryAddActions } from '@/lib/use-library-add-actions';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useMediaStatusStore } from '@/contexts/media-status-context';
import { LayoutList, LayoutGrid } from 'lucide-react';


export function MovieSearch() {
  const [query, setQuery] = useState('');
  const [year, setYear] = useState('');
  const [results, setResults] = useState<MovieFromSearch[]>([]);
  // TMDb failed, so `results` are the titles of our own catalogue alone.
  const [incomplete, setIncomplete] = useState(false);
  const [existingIds, setExistingIds] = useState<string[]>([]);
  const [wishlistIds, setWishlistIds] = useState<string[]>([]);
  // Tells "library is empty" (loaded → all arrays empty) from "library state
  // is unknown" (prefetch failed → arrays stay at their empty defaults);
  // without it users could mutate on a wrong `wasInLibrary`. Set to `true`
  // only after a successful `/api/movies?summary=1`; a remount (page refresh)
  // resets it, which is the recovery the failure toast suggests.
  const [libraryStatusLoaded, setLibraryStatusLoaded] = useState(false);
  // "Fetch in flight" vs "settled": the warning banner is gated on
  // `!fetching && !loaded`, so it does not flash during a healthy 50-200ms
  // round-trip and appears only after the fetch DEFINITIVELY failed.
  const [libraryStatusFetching, setLibraryStatusFetching] = useState(true);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // The number of the search the page waits for. Emptying the box and starting
  // another search move it on, and an answer to an older one changes nothing.
  const currentSearch = useRef(0);
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('grid');

  // Per-card library status reads from MediaStatusStore (MovieCardWithStatus),
  // which carries adds from other surfaces (DeepDive too) without a
  // router.refresh. existingIds/wishlistIds are ONLY the summary-seeded
  // fallback the store overlays; they are not mutated as status truth.
  const { push: pushDeepDive } = useDeepDive();
  const mediaStatusStore = useMediaStatusStore();

  function openDetail(movie: MovieFromSearch) {
    const parsed = parseLibraryId(movie.id);
    if (!parsed) return;
    if (movie.mediaType !== 'movie' && movie.mediaType !== 'tv') {
      toast({
        variant: 'destructive',
        title: 'Cannot open details',
        description: 'Missing or invalid media type for this item.',
      });
      return;
    }
    // TDeepDiveEntry needs the composite identity (id + mediaType). The
    // initial status is the store's value if a mutation this session set
    // it, else the summary fallback, so DeepDive opens with the right badge.
    const initialStatus =
      mediaStatusStore.getStatus(parsed.mediaType, parsed.tmdbId) ??
      fallbackStatusFromArrays(movie.id, existingIds, wishlistIds);
    pushDeepDive({
      kind:      'movie',
      id:        parsed.tmdbId,
      mediaType: parsed.mediaType,
      initialStatus,
    });
  }

  useEffect(() => {
    // Slim payload: only id + inWishList, for the "already in library"
    // badges; the full library shape would be 10-20× larger on big Nests.
    //
    // `fetch` resolves on HTTP errors (401 after session expiry, 500), hence
    // the `res.ok` guard: an error body fed into `.map()` would throw, or
    // leave the id arrays wrong so owned titles look addable. On failure the
    // empty defaults stay and a destructive toast says the badges may be
    // wrong until a refresh / re-login.
    void (async () => {
        try {
            const res = await fetch('/api/movies?summary=1');
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const movies = await res.json() as { id: string; inWishList: boolean }[];
            setExistingIds(movies.map(m => m.id));
            setWishlistIds(movies.filter(m => m.inWishList).map(m => m.id));
            setLibraryStatusLoaded(true);
        } catch (error) {
            console.error('Library prefetch failed:', error);
            toast({
                variant: 'destructive',
                title: 'Could not load library status',
                description: '"In library" badges may not be accurate. Refresh to try again, or sign in again if the issue persists.',
            });
        } finally {
            setLibraryStatusFetching(false);
        }
    })();
  }, []);

  useEffect(() => {
    if (!query) {
      currentSearch.current += 1;
      setIsLoading(false);
      setResults([]);
      setIsOpen(false);
      setYear('');
    }
  }, [query]);

  async function fetchMovies(
      searchQuery: string,
      searchYear: string
  ): Promise<void> {
    if (!searchQuery && !searchYear) {
      setResults([]);
      setIsOpen(false);
      return;
    }

    const search = ++currentSearch.current;
    const isCurrent = () => search === currentSearch.current;
    let refusal: { status: number; message: string | null } | null = null;
    setIsLoading(true);

    try {
      // existingIds / wishlistIds are seeded once on mount; re-pulling the
      // library per search would delay the TMDB call by a second or two on a
      // large Nest. A second click during a search is stopped at the call site
      // (isLoading check, disabled Search button). Emptying the box ends that:
      // another search may start while the older request is still on its way.
      // The same search within 30s comes from the browser cache (the
      // Cache-Control header of /api/search).
      const res = await fetch(
          `/api/search?query=${encodeURIComponent(searchQuery)}&year=${encodeURIComponent(searchYear)}`,
      );
      if (!res.ok) {
        refusal = { status: res.status, message: await readApiError(res) };
        throw new Error(`HTTP ${res.status}`);
      }
      // /api/search returns { source: 'db' | 'mixed' | 'tmdb', results: [...] };
      // a bare array, the older format, is accepted too, so that a cached answer
      // does not break the search box after an update of the app.
      const payload = await res.json() as SearchResponse | MediaSearchHit[];
      if (!isCurrent()) return;
      const rawResults = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.results)
          ? payload.results
          : [];

      const movies: MovieFromSearch[] = rawResults.map((m) => {
        const parsed = parseLibraryId(m.id);
        return {
          id: m.id,
          tmdbId: parsed?.tmdbId,
          mediaType: parsed?.mediaType ?? m.mediaType,
          title: m.title,
          overview: m.overview,
          releaseDate: m.releaseDate,
          posterPath: m.posterPath,
          tmdbRating: m.tmdbRating,
          actors: m.actors ?? '',
          inWatchList: true,
          inWishList: false,
        };
      });

      setResults(movies);
      setIncomplete(!Array.isArray(payload) && payload?.incomplete === true);
      setIsOpen(movies.length > 0);

      if (movies.length === 0) {
        toast({
          variant: 'destructive',
          title: 'No results found',
          description: 'Please check your search terms and try again.',
        });
      }
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Search failed:', err);

      if (refusal?.status === 401) {
        toast({
          variant: 'destructive',
          // Long enough to read it and to press "Sign in".
          duration: 15000,
          title: 'Search failed',
          description: SESSION_REFUSED_MESSAGE,
          action: (
            <ToastAction altText="Sign in" onClick={leaveThroughSessionExpired}>
              Sign in
            </ToastAction>
          ),
        });
      } else {
        toast({
          variant: 'destructive',
          title: 'Search failed',
          description: refusal?.message ?? 'Please try again.',
        });
      }

      setResults([]);
      setIsOpen(false);
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  }

  const handleSearchClick = () => {
    if (isLoading || !query.trim()) return;
    void fetchMovies(query.trim(), year);
  };
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') handleSearchClick();
  };
  const clearQuery = () => {
    setQuery('');
    setResults([]);
    setIsOpen(false);
  };
  const clearYear = () => setYear('');

  // Add handlers: the optimistic flip, performLibraryAction and rollback live
  // in `useLibraryAddActions`. Status is read and written through
  // MediaStatusStore (store ?? summary-array fallback), so an Add propagates
  // app-wide without a router.refresh. The `libraryStatusLoaded` gate stays
  // here: after a failed summary fetch the fallback is a stale empty set,
  // mis-computing `wasInLibrary`.
  const { handleAddToNest: baseHandleAddToNest, handleAddToWishlist: baseHandleAddToWishlist } =
    useLibraryAddActions({
      getStatus: (movie) => {
        const parsed = parseLibraryId(movie.id);
        const fallback = fallbackStatusFromArrays(movie.id, existingIds, wishlistIds);
        if (!parsed) return fallback;
        return mediaStatusStore.getStatus(parsed.mediaType, parsed.tmdbId) ?? fallback;
      },
      applyOptimistic: (movie, toWishlist) => {
        const parsed = parseLibraryId(movie.id);
        if (!parsed) return () => {};
        const { tmdbId, mediaType } = parsed;
        const previous =
          mediaStatusStore.getStatus(mediaType, tmdbId) ??
          fallbackStatusFromArrays(movie.id, existingIds, wishlistIds);
        mediaStatusStore.setStatus({
          tmdbId,
          mediaType,
          status: { inNest: !toWishlist, inWishlist: toWishlist },
        });
        return function rollback() {
          mediaStatusStore.setStatus({ tmdbId, mediaType, status: previous });
        };
      },
      // No onSuccess — rankings/search have no server-rendered data that
      // changes on add; status sync is the store.
    });

  function guardLibraryStatusLoaded(): boolean {
    if (libraryStatusLoaded) return true;
    toast({
      variant: 'destructive',
      title: 'Library status unavailable',
      description: 'Refresh to try again, or sign in again if the issue persists.',
    });
    return false;
  }

  function handleAddToWishlist(movie: MovieFromSearch) {
    if (!guardLibraryStatusLoaded()) return;
    void baseHandleAddToWishlist(movie);
  }

  function handleAddToNest(movie: MovieFromSearch) {
    if (!guardLibraryStatusLoaded()) return;
    void baseHandleAddToNest(movie);
  }

  const ViewToggle = () => (
    <div className="flex items-center gap-1 bg-gray-100 dark:bg-zinc-800 rounded-lg p-1">
      <button
        onClick={() => setViewMode('list')}
        aria-label="List view"
        className={`p-1.5 rounded-md transition-colors ${viewMode === 'list' ? 'bg-white dark:bg-zinc-600 text-indigo-700 dark:text-yellow-300 shadow-sm' : 'text-gray-400 dark:text-zinc-500 hover:text-gray-600 dark:hover:text-zinc-300'}`}
      >
        <LayoutList className="w-4 h-4" />
      </button>
      <button
        onClick={() => setViewMode('grid')}
        aria-label="Grid view"
        className={`p-1.5 rounded-md transition-colors ${viewMode === 'grid' ? 'bg-white dark:bg-zinc-600 text-indigo-700 dark:text-yellow-300 shadow-sm' : 'text-gray-400 dark:text-zinc-500 hover:text-gray-600 dark:hover:text-zinc-300'}`}
      >
        <LayoutGrid className="w-4 h-4" />
      </button>
    </div>
  );

  return (
      <div className="w-full flex flex-col flex-1 min-h-0">
        <div className="relative flex items-center justify-center gap-2 w-full shrink-0">
          <div className="relative w-[25rem]">
            <Input
                placeholder="Add movie to nest via title..."
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                className="bg-white dark:bg-zinc-700 text-gray-900 dark:text-white border border-indigo-400/60 dark:border-yellow-300/60 pr-10 h-[2.5rem] box-border placeholder:text-gray-400 dark:placeholder:text-zinc-400 focus-visible:ring-indigo-400/50 focus-visible:border-indigo-600 dark:focus-visible:ring-yellow-300/50 dark:focus-visible:border-yellow-300"
            />
            {query && (
                <button type="button" onClick={clearQuery} className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-gray-900 dark:hover:text-yellow-300 text-sm transition-colors">✕</button>
            )}
          </div>
          <div className="relative w-[9.375rem]">
            <Input
                placeholder="Year..."
                value={year}
                onChange={e => setYear(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={!query.trim()}
                className="bg-white dark:bg-zinc-700 text-gray-900 dark:text-white border border-indigo-400/60 dark:border-yellow-300/60 pr-10 h-[2.5rem] box-border placeholder:text-gray-400 dark:placeholder:text-zinc-400 focus-visible:ring-indigo-400/50 focus-visible:border-indigo-600 dark:focus-visible:ring-yellow-300/50 dark:focus-visible:border-yellow-300 disabled:opacity-40 disabled:cursor-not-allowed"
            />
            {year && (
                <button type="button" onClick={clearYear} className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-gray-900 dark:hover:text-yellow-300 text-sm transition-colors">✕</button>
            )}
          </div>
          <Button
              onClick={handleSearchClick}
              disabled={isLoading || !query.trim()}
              className="w-[8.125rem] bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-yellow-300 dark:text-black dark:hover:bg-yellow-400 disabled:bg-gray-200 disabled:text-gray-400 dark:disabled:bg-gray-100 dark:disabled:text-gray-400"
          >
            {isLoading ? 'Searching...' : 'Search'}
          </Button>
          <div className="absolute right-0 top-1/2 -translate-y-1/2">
            <ViewToggle />
          </div>
        </div>

        {/* Panel: results/placeholder. Bulk-import lives on /transfer; this
            page is for one-off search-driven discovery only. */}
        <div className="mt-3 [@media(min-height:1081px)]:mt-5 flex-1 min-h-0 flex flex-col bg-white/70 dark:bg-zinc-900/40 backdrop-blur-md rounded-2xl border border-white/90 dark:border-zinc-800/50 p-3">
          {/* Shown only while library status is unknown (prefetch failed).
              Results and DiscoverTrending stay usable read-only; the handler
              guards block Add actions. With the empty default arrays the
              cards show Add buttons and no ownership labels ("In Nest" /
              "In Planned") - the closest neutral state. */}
          {!libraryStatusFetching && !libraryStatusLoaded && (
            <div className="mb-3 px-3 py-2 rounded-md border border-red-400/40 bg-red-50 dark:bg-red-400/10 text-red-800 dark:text-red-300 text-xs">
              Library status unavailable - ownership badges are hidden and
              Add actions are disabled. Refresh to try again, or sign in
              again if the issue persists.
            </div>
          )}
          {isOpen ? (
              <div className="overflow-y-auto flex-1 min-h-0 scrollbar-gutter-stable">
                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-2 px-1 py-1">
                    <h3 className="text-xs uppercase tracking-wider text-indigo-700 dark:text-amber-400 font-semibold">
                      Search results
                    </h3>
                    {incomplete && (
                      <p role="status" className="text-xs text-gray-600 dark:text-zinc-400">
                        TMDb is unavailable right now, so some titles may be missing.
                      </p>
                    )}
                  </div>
                  <div className={viewMode === 'grid' ? 'grid grid-cols-5 [@media(min-width:1800px)_and_(min-height:1081px)]:grid-cols-6 gap-x-3 gap-y-4 [@media(min-height:1081px)]:gap-x-4 [@media(min-height:1081px)]:gap-y-5 p-1 pr-3' : 'flex flex-col gap-3 pr-3'}>
                    {results.map(movie => (
                        <MovieCardWithStatus
                            key={movie.id}
                            movie={movie}
                            existingIds={existingIds}
                            wishlistIds={wishlistIds}
                            viewMode={viewMode}
                            mutationDisabled={!libraryStatusLoaded}
                            onAddToNest={handleAddToNest}
                            onAddToWishlist={handleAddToWishlist}
                            onViewDetails={openDetail}
                        />
                    ))}
                  </div>
                </div>
              </div>
          ) : (
              <DiscoverTrending
                existingIds={existingIds}
                wishlistIds={wishlistIds}
                viewMode={viewMode}
                onAddToNest={handleAddToNest}
                onAddToWishlist={handleAddToWishlist}
                onViewDetails={openDetail}
                mutationDisabled={!libraryStatusLoaded}
              />
          )}
        </div>
      </div>
  );
}