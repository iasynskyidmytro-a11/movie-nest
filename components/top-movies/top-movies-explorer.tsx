'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Container } from '@/components/ui/container';
import {
  Loader2,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Calendar,
  Globe,
  Clock,
  ListOrdered,
  LayoutGrid,
} from 'lucide-react';
import {
  UNAUTHENTICATED,
  useTopMovies,
  type ModeKey,
  type SizeKey,
} from '@/components/top-movies/use-top-movies';
import {
  type TopMovieItem,
  type SortKey,
} from '@/components/top-movies/top-movie-card';
import { TopMoviesTabs } from '@/components/top-movies/top-movies-tabs';
import { TOP_PANE_HEIGHT, TopMoviesList, topItemKey } from '@/components/top-movies/top-movies-list';
import { TopMovieDetailsPane } from '@/components/top-movies/top-movie-details-pane';
import { LIST_COLUMNS } from '@/lib/list-styles';
import { leaveThroughSessionExpired, SESSION_REFUSED_MESSAGE } from '@/lib/log-out';
import { TopMoviesMosaic } from '@/components/top-movies/top-movies-mosaic';
import { MediaTypeToggle } from '@/components/top-movies/media-type-toggle';
import { DecadePicker } from '@/components/top-movies/decade-picker';
import { isDecade, type Decade } from '@/lib/decade';
import { ALL_TIME_TOP_SIZE, FIRST_MOVIE_YEAR, PERIOD_TOP_SIZE } from '@/lib/ranking-rules';
import type { MediaTypeKey } from '@/lib/media-item-service';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useMediaStatusStore } from '@/contexts/media-status-context';

const DEFAULT_DECADE: Decade = 2020;
// sessionStorage key — schema evolves additively; legacy reads tolerated.
// Today's shape: {mediaType, mode, year, decade, sort, size}, `year` only when
// one was chosen.
const STORAGE_KEY = 'topMovies:state';

// ─── (mediaType, mode, sort) compatibility ────────────────────────────────────
// Movies: mode ∈ {all-time, year}; sort ∈ {rating, revenue}
// TV:     mode ∈ {all-time, decade}; sort='rating' only
// URL / sessionStorage params are normalized on read, so a stale link like
// `?mediaType=tv&mode=year&sort=revenue` lands on a valid state.
function normalizeMode(mediaType: MediaTypeKey, mode: string | null): ModeKey {
  if (mode === 'all-time') return 'all-time';
  if (mediaType === 'movie' && mode === 'year')   return 'year';
  if (mediaType === 'tv'    && mode === 'decade') return 'decade';
  // Cross-mediaType bleed (e.g. tv+year, movie+decade) defaults to all-time.
  return 'all-time';
}

function normalizeSort(mediaType: MediaTypeKey, sort: string | null): SortKey {
  if (mediaType === 'tv') return 'rating';
  // mediaType === 'movie' — accept either valid value, default revenue.
  return sort === 'rating' ? 'rating' : 'revenue';
}

function normalizeYear(raw: string | null, sort: SortKey): number | null {
  const year = parseInt(raw ?? '', 10);
  if (!Number.isFinite(year)) return null;
  return Math.min(Math.max(year, FIRST_MOVIE_YEAR[sort]), new Date().getFullYear());
}

// The length of a whole top differs, so any size but 10 means the whole one: a
// link with `size=100` opens the Top 30 of a year.
function wholeTop(mode: ModeKey, sort: SortKey): SizeKey {
  return mode === 'all-time' ? ALL_TIME_TOP_SIZE : PERIOD_TOP_SIZE[sort];
}

function normalizeSize(raw: string | null, mode: ModeKey, sort: SortKey): SizeKey {
  return raw === '30' || raw === '100' ? wholeTop(mode, sort) : 10;
}

type TopState = {
  mediaType: MediaTypeKey;
  mode:      ModeKey;
  year:      number | null;   // null - none is chosen: the server opens the latest filled one
  decade:    Decade;
  sort:      SortKey;
  size:      SizeKey;
};
const STATE_KEYS = ['mediaType', 'mode', 'year', 'decade', 'sort', 'size'] as const satisfies readonly (keyof TopState)[];

// The valid state that the params of the address stand for.
function readState(params: Pick<URLSearchParams, 'get'>): TopState {
  const mediaType: MediaTypeKey = params.get('mediaType') === 'tv' ? 'tv' : 'movie';
  const mode   = normalizeMode(mediaType, params.get('mode'));
  const sort   = normalizeSort(mediaType, params.get('sort'));
  const decade = parseInt(params.get('decade') ?? '', 10);
  return {
    mediaType,
    mode,
    sort,
    year:   normalizeYear(params.get('year'), sort),
    decade: isDecade(decade) ? decade : DEFAULT_DECADE,
    size:   normalizeSize(params.get('size'), mode, sort),
  };
}

// Rewrites the params that are there to the values they stand for, so that no
// invalid combination reaches the address.
function normalizeParams(params: URLSearchParams): void {
  const state = readState(params);
  for (const key of STATE_KEYS) {
    const value = state[key];
    if (value == null) params.delete(key);
    else if (params.has(key)) params.set(key, String(value));
  }
}

// The server page wrapper enforces auth; a session that expires mid-visit shows
// as a 401, for which ErrorView offers the sign-in.
// <Suspense> is needed because useSearchParams() opts the route out of
// static generation.
export function TopMoviesExplorer() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TopMoviesExplorerContent />
    </Suspense>
  );
}

function TopMoviesExplorerContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentYear = new Date().getFullYear();

  // ─── URL state (source of truth) ────────────────────────────────────────
  const { mediaType, mode, year: chosenYear, decade, sort, size } = readState(searchParams);

  // Writes some params and replaces the URL. What the change makes invalid is
  // put right with it: tv+revenue, a year before the first one of Top Rated, the
  // size of another top.
  function setQueryParams(next: Partial<TopState>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const key of STATE_KEYS) {
      if (next[key] != null) params.set(key, String(next[key]));
    }

    // Cross-mediaType coercion. Translate the user's "I want a time
    // bucket" intent across the schism: year ↔ decade. Users who were on
    // 'all-time' stay there.
    if (next.mediaType === 'tv' && mode === 'year') {
      params.set('mode', 'decade');
    } else if (next.mediaType === 'movie' && mode === 'decade') {
      params.set('mode', 'year');
    }
    normalizeParams(params);

    // replace, not push — we don't want every toggle tweak in browser history.
    router.replace(`/top-movies?${params.toString()}`);
  }

  const { items, listYear, loading, error, retry } = useTopMovies({
    mediaType,
    mode,
    year: chosenYear,
    decade,
    sort,
    size,
  });
  // Unknown until the first list is there. When it could not be loaded, the picker
  // still has to lead to the other years.
  const year = chosenYear ?? listYear ?? (error ? currentYear : null);

  // The title open in the details pane of the list (any size but 10), by composite
  // key. Falls back to the first place when nothing was clicked yet or the
  // list no longer holds it.
  const [openKey, setOpenKey] = useState<string | null>(null);
  const openItem = items.find((it) => topItemKey(it) === openKey) ?? null;
  const selectItem = useCallback((item: TopMovieItem) => setOpenKey(topItemKey(item)), []);

  // Per-card library status comes from the MediaStatusStore (tiles and rows
  // use useTopMovieStoreStatus). Rankings are not a membership surface: an
  // add flips a badge, the row stays. The store is keyed app-wide, so it
  // survives mode/sort/size switches and mutations from any surface.
  //
  // The Top 10 opens titles in the global DeepDive; openDetail reads
  // initialStatus from the store so the badge is right after a mutation
  // elsewhere.
  const { push: pushDeepDive } = useDeepDive();
  const mediaStatusStore = useMediaStatusStore();

  function openDetail(item: TopMovieItem) {
    const fallback = {
      inNest:     item.inLibrary && !item.inWishList,
      inWishlist: item.inWishList,
    };
    const initialStatus =
      mediaStatusStore.getStatus(item.mediaType, item.tmdbId) ?? fallback;
    pushDeepDive({
      kind:      'movie',
      id:        item.tmdbId,
      mediaType: item.mediaType,
      initialStatus,
    });
  }

  // With no query params on first mount, restore the URL from
  // sessionStorage; explicit URL params (shared links) always win.
  const [hasHydrated, setHasHydrated] = useState(false);

  useEffect(() => {
    const hasAnyUrlParam = STATE_KEYS.some((key) => searchParams.has(key));

    if (!hasAnyUrlParam) {
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (raw) {
          const saved = JSON.parse(raw) as Partial<Record<keyof TopState, unknown>>;
          const params = new URLSearchParams();
          for (const key of STATE_KEYS) {
            const value = saved[key];
            if (typeof value === 'string' || typeof value === 'number') params.set(key, String(value));
          }
          normalizeParams(params);

          if (params.toString()) {
            router.replace(`/top-movies?${params.toString()}`);
          }
        }
      } catch {
        // ignore parse / storage errors
      }
    }
    setHasHydrated(true);
    // Run once on mount; router and searchParams are stable enough for this
    // one-shot use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist current state. Skipped until after hydration to avoid
  // overwriting saved state with the pre-hydration default render.
  useEffect(() => {
    if (!hasHydrated) return;
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        // A year nobody chose is left out: the default moves on with the tops.
        JSON.stringify({ mediaType, mode, year: chosenYear ?? undefined, decade, sort, size }),
      );
    } catch {
      // ignore quota errors
    }
  }, [hasHydrated, mediaType, mode, chosenYear, decade, sort, size]);

  const isMovie = mediaType === 'movie';
  const showYearPicker   = isMovie && mode === 'year';
  const showDecadePicker = !isMovie && mode === 'decade';

  return (
    <div className="h-full flex flex-col overflow-y-auto [scrollbar-gutter:stable]">
      {/* Full page width: the Top 10 mosaic fills it (TopMoviesMosaic). The
          Top 10 may be higher than the window, and the page scrolls; the list
          is as high as the room there is (min-h-0), its panes scroll. */}
      <Container className={`px-4 sm:px-6 lg:px-8 pt-8 pb-4 flex flex-col flex-1 [@media(max-height:1080px)]:pt-3 ${size === 10 ? '' : 'min-h-0'}`}>
        <div className="flex flex-wrap items-center gap-3 mb-4 shrink-0 [@media(max-height:1080px)]:mb-2">
          <h1 className="sr-only">Top</h1>
          <MediaTypeToggle
            mediaType={mediaType}
            onChange={(m) => setQueryParams({ mediaType: m })}
          />
          {isMovie && (
            <TopMoviesTabs
              sort={sort}
              onChange={(s) => setQueryParams({ sort: s })}
            />
          )}
          <ModeToggle
            mediaType={mediaType}
            mode={mode}
            onChange={(m) => setQueryParams({ mode: m })}
          />
          {showYearPicker && (
            <YearPicker
              year={year}
              min={FIRST_MOVIE_YEAR[sort]}
              max={currentYear}
              onChange={(y) => setQueryParams({ year: y })}
            />
          )}
          {showDecadePicker && (
            <DecadePicker
              decade={decade}
              onChange={(d) => setQueryParams({ decade: d })}
            />
          )}
          <div className="ml-auto">
            <SizeToggle
              size={size}
              whole={wholeTop(mode, sort)}
              onChange={(n) => setQueryParams({ size: n })}
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col">
          {error ? (
            <ErrorView
              mediaType={mediaType}
              mode={mode}
              year={chosenYear}
              decade={decade}
              message={error}
              onRetry={retry}
            />
          ) : items.length === 0 && loading ? (
            <CenteredLoader />
          ) : items.length === 0 ? (
            <EmptyView
              mediaType={mediaType}
              mode={mode}
              year={year}
              decade={decade}
            />
          ) : size === 10 ? (
            <TopMoviesMosaic
              items={items}
              sort={sort}
              loading={loading}
              onOpenDetail={openDetail}
            />
          ) : (
            <div
              aria-busy={loading}
              className={`${TOP_PANE_HEIGHT} ${LIST_COLUMNS} transition-opacity duration-200 ${
                loading ? 'opacity-60' : 'opacity-100'
              }`}
            >
              <div>
                <TopMoviesList
                  items={items}
                  sort={sort}
                  selectedKey={topItemKey(openItem ?? items[0])}
                  onSelect={selectItem}
                />
              </div>
              <div>
                <TopMovieDetailsPane item={openItem ?? items[0]} />
              </div>
            </div>
          )}
        </div>
      </Container>
    </div>
  );
}

function ModeToggle({
  mediaType,
  mode,
  onChange,
}: {
  mediaType: MediaTypeKey;
  mode:      ModeKey;
  onChange:  (mode: ModeKey) => void;
}) {
  const secondary: ModeKey = mediaType === 'movie' ? 'year' : 'decade';
  const secondaryLabel = mediaType === 'movie' ? 'Year' : 'Decade';
  const SecondaryIcon = mediaType === 'movie' ? Calendar : Clock;

  return (
    <div className="inline-flex rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-white/80 dark:bg-zinc-800/40">
      <ToggleButton
        active={mode === 'all-time'}
        onClick={() => onChange('all-time')}
        icon={<Globe className="w-4 h-4" />}
        label="All-Time"
      />
      <ToggleButton
        active={mode === secondary}
        onClick={() => onChange(secondary)}
        icon={<SecondaryIcon className="w-4 h-4" />}
        label={secondaryLabel}
      />
    </div>
  );
}

function SizeToggle({
  size,
  whole,
  onChange,
}: {
  size:     SizeKey;
  whole:    SizeKey;
  onChange: (size: SizeKey) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-white/80 dark:bg-zinc-800/40">
      <ToggleButton
        active={size === 10}
        onClick={() => onChange(10)}
        icon={<LayoutGrid className="w-4 h-4" />}
        label="Top 10"
      />
      <ToggleButton
        active={size === whole}
        onClick={() => onChange(whole)}
        icon={<ListOrdered className="w-4 h-4" />}
        label={`Top ${whole}`}
      />
    </div>
  );
}

function ToggleButton({
  active,
  onClick,
  icon,
  label,
}: {
  active:  boolean;
  onClick: () => void;
  icon:    React.ReactNode;
  label:   string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'inline-flex items-center gap-2 px-4 py-1.5 rounded-md text-sm font-semibold transition-colors ' +
        (active
          ? 'bg-indigo-700 text-white dark:bg-amber-400 dark:text-black shadow-md'
          : 'text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-200')
      }
    >
      {icon}
      {label}
    </button>
  );
}

function YearPicker({
  year,
  min,
  max,
  onChange,
  disabled = false,
}: {
  year:      number | null;
  min:       number;
  max:       number;
  onChange:  (year: number) => void;
  disabled?: boolean;
}) {
  const text = year == null ? '' : String(year);
  const [draft, setDraft] = useState(text);

  useEffect(() => {
    setDraft(text);
  }, [text]);

  function commit() {
    if (disabled) return;
    const n = parseInt(draft, 10);
    if (Number.isFinite(n)) {
      const clamped = n < min ? min : n > max ? max : n;
      setDraft(String(clamped));
      // Leaving the field is no choice: a year that opened by itself would be remembered.
      if (clamped !== year) onChange(clamped);
    } else {
      setDraft(text);
    }
  }

  const canPrev = !disabled && year != null && year > min;
  const canNext = !disabled && year != null && year < max;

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
        onClick={() => canPrev && onChange(year - 1)}
        disabled={!canPrev}
        title={disabled ? 'Switch to "Year" mode to enable' : 'Previous year'}
        aria-label="Previous year"
        className="inline-flex items-center justify-center w-8 h-8 rounded-md text-indigo-700 dark:text-amber-400 hover:bg-indigo-50 dark:hover:bg-amber-400/10 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>
      <input
        type="text"
        inputMode="numeric"
        value={disabled ? '' : draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        aria-label="Year"
        disabled={disabled}
        className="w-20 text-center text-lg font-bold tabular-nums bg-transparent text-gray-900 dark:text-white border-0 focus:outline-hidden focus:ring-0 disabled:cursor-not-allowed"
      />
      <button
        type="button"
        onClick={() => canNext && onChange(year + 1)}
        disabled={!canNext}
        title={disabled ? 'Switch to "Year" mode to enable' : 'Next year'}
        aria-label="Next year"
        className="inline-flex items-center justify-center w-8 h-8 rounded-md text-indigo-700 dark:text-amber-400 hover:bg-indigo-50 dark:hover:bg-amber-400/10 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  );
}

function CenteredLoader() {
  return (
    <div className="flex-1 flex items-center justify-center min-h-[200px]">
      <Loader2 className="w-8 h-8 animate-spin text-indigo-600 dark:text-amber-400" />
    </div>
  );
}

function ErrorView({
  mediaType,
  mode,
  year,
  decade,
  message,
  onRetry,
}: {
  mediaType: MediaTypeKey;
  mode:      ModeKey;
  year:      number | null;
  decade:    Decade;
  message:   string;
  onRetry:   () => void;
}) {
  const sessionRefused = message === UNAUTHENTICATED;
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center min-h-[200px]">
      <AlertCircle className="w-8 h-8 text-red-500" />
      <p className="text-sm text-gray-700 dark:text-zinc-300">
        {failureLabel(mediaType, mode, year, decade)}
      </p>
      <p className="text-xs text-gray-500 dark:text-zinc-500">
        {sessionRefused ? SESSION_REFUSED_MESSAGE : message}
      </p>
      <Button variant="outline" onClick={sessionRefused ? leaveThroughSessionExpired : onRetry}>
        {sessionRefused ? 'Sign in' : 'Retry'}
      </Button>
    </div>
  );
}

function EmptyView({
  mediaType,
  mode,
  year,
  decade,
}: {
  mediaType: MediaTypeKey;
  mode:      ModeKey;
  year:      number | null;
  decade:    Decade;
}) {
  return (
    <div className="flex-1 flex items-center justify-center min-h-[200px]">
      <p className="text-sm text-gray-500 dark:text-zinc-400">
        {emptyLabel(mediaType, mode, year, decade)}
      </p>
    </div>
  );
}

function failureLabel(
  mediaType: MediaTypeKey,
  mode:      ModeKey,
  year:      number | null,
  decade:    Decade,
): string {
  if (mediaType === 'movie') {
    return mode === 'year'
      ? `Failed to load top movies${year == null ? '' : ` for ${year}`}.`
      : 'Failed to load all-time top movies.';
  }
  return mode === 'decade'
    ? `Failed to load top TV series for the ${decade}s.`
    : 'Failed to load all-time top TV series.';
}

function emptyLabel(
  mediaType: MediaTypeKey,
  mode:      ModeKey,
  year:      number | null,
  decade:    Decade,
): string {
  if (mediaType === 'movie') {
    return mode === 'year'
      ? `No movies found${year == null ? '' : ` for ${year}`}.`
      : 'No ranking data available.';
  }
  return mode === 'decade'
    ? `No TV series found for the ${decade}s.`
    : 'No TV ranking data available.';
}

function PageSkeleton() {
  return (
    <div className="h-full flex items-center justify-center">
      <Loader2 className="w-8 h-8 animate-spin text-indigo-600 dark:text-amber-400" />
    </div>
  );
}
