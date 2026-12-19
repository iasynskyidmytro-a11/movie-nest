'use client';

import { useCallback, useEffect, useState } from 'react';
import { HelpCircle, RefreshCw } from 'lucide-react';
import { MovieCardWithStatus } from '@/components/movie-card-with-status';
import type { MovieFromSearch } from '@/types/movie';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';

// Trending-of-the-week panel for /discover, backed by TMDB's
// `/trending/all/week` (via `/api/trending`). The response is cached per
// browser in localStorage; the user refreshes it with the Update button,
// which is disabled for COOLDOWN_HOURS after each successful fetch so it
// cannot hammer TMDB. There is no server-side cron, so the list can stay
// stale for weeks; the "last updated" label says so.
//
// Bump the STORAGE_KEY version when the item shape or the list size changes:
// otherwise a browser keeps its cached list until the user clicks Update.

type CachedTrending = {
  fetchedAt: number;
  items: MovieFromSearch[];
};

const STORAGE_KEY = 'discover:trending:v2';
const COOLDOWN_HOURS = 12;
const COOLDOWN_MS = COOLDOWN_HOURS * 60 * 60 * 1000;

function readCache(): CachedTrending | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedTrending> | null;
    if (typeof parsed?.fetchedAt !== 'number' || !Array.isArray(parsed.items)) return null;
    return { fetchedAt: parsed.fetchedAt, items: parsed.items };
  } catch {
    return null;
  }
}

function writeCache(cache: CachedTrending) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // localStorage can be unavailable (private mode, quota) — degrade silently.
  }
}

function formatRelativePast(ms: number): string {
  const delta = Date.now() - ms;
  if (delta < 60_000) return 'just now';
  const min = Math.floor(delta / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  const wk = Math.floor(day / 7);
  if (wk < 5) return `${wk}w ago`;
  const mo = Math.floor(day / 30);
  return `${mo}mo ago`;
}

function formatRelativeFuture(ms: number): string {
  const delta = ms - Date.now();
  if (delta <= 0) return 'now';
  const min = Math.ceil(delta / 60_000);
  if (min < 60) return `${min}m`;
  const hr = Math.ceil(min / 60);
  return `${hr}h`;
}

type Props = {
  existingIds:       string[];
  wishlistIds:       string[];
  viewMode:          'list' | 'grid';
  onAddToNest:       (movie: MovieFromSearch) => void;
  onAddToWishlist:   (movie: MovieFromSearch) => void;
  onViewDetails:     (movie: MovieFromSearch) => void;
  // Forwarded to each MovieCard so failed/disabled mutations show the
  // red blocked-overlay instead of the green added-overlay. See
  // movie-card.tsx prop docs.
  mutationDisabled?: boolean;
};

export function DiscoverTrending({
  existingIds,
  wishlistIds,
  viewMode,
  onAddToNest,
  onAddToWishlist,
  onViewDetails,
  mutationDisabled = false,
}: Props) {
  const [items, setItems] = useState<MovieFromSearch[]>([]);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `tick` keeps the relative-time label and the cooldown lock-state honest
  // without re-fetching — bumped every minute via setInterval below.
  const [, setTick] = useState(0);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/trending');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as CachedTrending;
      setItems(data.items);
      setFetchedAt(data.fetchedAt);
      writeCache(data);
    } catch (err) {
      console.error('[DiscoverTrending] refresh failed:', err);
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const cached = readCache();
    if (cached && cached.items.length > 0) {
      setItems(cached.items);
      setFetchedAt(cached.fetchedAt);
    } else {
      // First-ever visit (no cache) — auto-seed once so the panel isn't blank.
      void refresh();
    }
  }, [refresh]);

  // Tick the relative-time/lock display once a minute; cheap and visible.
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const cooldownRemaining = fetchedAt === null ? 0 : Math.max(0, fetchedAt + COOLDOWN_MS - Date.now());
  const canUpdate = !loading && cooldownRemaining === 0;
  const updateLabel = loading
    ? 'Updating…'
    : cooldownRemaining > 0
      ? `Available in ${formatRelativeFuture(fetchedAt! + COOLDOWN_MS)}`
      : 'Update';

  const containerCls = viewMode === 'grid' ? 'grid grid-cols-5 [@media(min-width:1800px)_and_(min-height:1081px)]:grid-cols-6 gap-3 [@media(min-height:1081px)]:gap-4 p-1 pr-3' : 'flex flex-col gap-3 pr-3';

  return (
    <div className="overflow-y-auto flex-1 min-h-0 scrollbar-gutter-stable">
      <div className="flex flex-col gap-3">
        {/* Header row: title + last-updated + Update button + help tooltip */}
        <div className="flex items-center gap-2 px-1">
          <h3 className="text-xs uppercase tracking-wider text-indigo-700 dark:text-amber-400 font-semibold">
            Trending this week
          </h3>
          {fetchedAt !== null && (
            <span className="text-xs text-gray-400 dark:text-zinc-500">
              · last updated {formatRelativePast(fetchedAt)}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={!canUpdate}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border border-indigo-300 dark:border-amber-400/50 text-indigo-700 dark:text-amber-400 hover:bg-indigo-50 dark:hover:bg-amber-400/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              {updateLabel}
            </button>
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="How trending works"
                    className="text-gray-400 dark:text-zinc-500 hover:text-indigo-700 dark:hover:text-amber-400 transition-colors"
                  >
                    <HelpCircle className="w-4 h-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left" className="max-w-xs leading-relaxed text-left">
                  <p>
                    Up to 24 movies and series trending this week. Click <span className="font-semibold">Update</span> to refresh.
                  </p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>

        {/* Body: grid or list of cards */}
        {loading && items.length === 0 ? (
          <div className="text-sm text-gray-400 dark:text-zinc-500 px-1 py-4">Loading trending titles…</div>
        ) : error && items.length === 0 ? (
          <div className="text-sm text-red-500 dark:text-red-400 px-1 py-4">
            Couldn&apos;t load trending. Try Update again later.
          </div>
        ) : items.length === 0 ? (
          <div className="text-sm text-gray-400 dark:text-zinc-500 px-1 py-4">
            No trending titles yet - click Update to fetch.
          </div>
        ) : (
          <div className={containerCls}>
            {items.map((movie) => (
              <MovieCardWithStatus
                key={movie.id}
                movie={movie}
                existingIds={existingIds}
                wishlistIds={wishlistIds}
                viewMode={viewMode}
                mutationDisabled={mutationDisabled}
                onAddToNest={onAddToNest}
                onAddToWishlist={onAddToWishlist}
                onViewDetails={onViewDetails}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
