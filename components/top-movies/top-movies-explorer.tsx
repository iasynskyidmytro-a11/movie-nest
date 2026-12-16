'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Container } from '@/components/ui/container';
import {
  Loader2,
  AlertCircle,
  Trophy,
  ChevronLeft,
  ChevronRight,
  Calendar,
  Globe,
  Clock,
  ListOrdered,
  LayoutGrid,
} from 'lucide-react';
import {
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
import { TopMoviesMosaic } from '@/components/top-movies/top-movies-mosaic';
import { MediaTypeToggle } from '@/components/top-movies/media-type-toggle';
import { DecadePicker } from '@/components/top-movies/decade-picker';
import { isDecade, type Decade } from '@/lib/decade';
import type { MediaTypeKey } from '@/lib/media-item-service';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useMediaStatusStore } from '@/contexts/media-status-context';

const MIN_YEAR = 1920;
const DEFAULT_DECADE: Decade = 2020;
// sessionStorage key — schema evolves additively; legacy reads tolerated.
// Today's shape: {mediaType, mode, year, decade, sort, size}.
const STORAGE_KEY = 'topMovies:state';

function clampYear(value: number, max: number): number {
  if (!Number.isFinite(value)) return max;
  if (value < MIN_YEAR) return MIN_YEAR;
  if (value > max) return max;
  return value;
}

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

// The server page wrapper enforces auth, so there is no login CTA here; a
// session that expires mid-visit shows as a 401 in the generic error UI.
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
  const mediaType: MediaTypeKey =
    searchParams.get('mediaType') === 'tv' ? 'tv' : 'movie';

  const mode: ModeKey = normalizeMode(mediaType, searchParams.get('mode'));

  const yearParam = parseInt(searchParams.get('year') ?? '', 10);
  const year = clampYear(yearParam, currentYear);

  const decadeParam = parseInt(searchParams.get('decade') ?? '', 10);
  const decade: Decade = isDecade(decadeParam) ? decadeParam : DEFAULT_DECADE;

  const sort: SortKey = normalizeSort(mediaType, searchParams.get('sort'));

  const sizeParam = searchParams.get('size');
  const size: SizeKey = sizeParam === '100' ? 100 : 10;

  // Writes some params and replaces the URL. On a mediaType flip, mode and
  // sort are coerced so invalid combinations (tv+year, tv+revenue) never
  // reach the URL.
  function setQueryParams(
    next: Partial<{
      mediaType: MediaTypeKey;
      mode:      ModeKey;
      year:      number;
      decade:    Decade;
      sort:      SortKey;
      size:      SizeKey;
    }>,
  ) {
    const params = new URLSearchParams(searchParams.toString());
    const nextMediaType = next.mediaType ?? mediaType;

    if (next.mediaType != null) {
      params.set('mediaType', next.mediaType);

      // Cross-mediaType coercion. Translate the user's "I want a time
      // bucket" intent across the schism: year ↔ decade. Users who were on
      // 'all-time' stay there.
      if (next.mediaType === 'tv' && mode === 'year') {
        params.set('mode', 'decade');
      } else if (next.mediaType === 'movie' && mode === 'decade') {
        params.set('mode', 'year');
      }

      // TV is rating-only — drop any lingering 'revenue' selection so the
      // hook and server stay in sync.
      if (next.mediaType === 'tv' && sort === 'revenue') {
        params.set('sort', 'rating');
      }
    }

    if (next.mode != null) {
      params.set('mode', next.mode);
    }
    if (next.year != null) {
      params.set('year', String(clampYear(next.year, currentYear)));
    }
    if (next.decade != null) {
      params.set('decade', String(next.decade));
    }
    if (next.sort != null) {
      // Defensive: refuse 'revenue' for tv even if a caller forgets.
      const safeSort: SortKey =
        nextMediaType === 'tv' ? 'rating' : next.sort;
      params.set('sort', safeSort);
    }
    if (next.size != null) {
      params.set('size', String(next.size));
    }

    // replace, not push — we don't want every toggle tweak in browser history.
    router.replace(`/top-movies?${params.toString()}`);
  }

  const { items, loading, error, retry } = useTopMovies({
    mediaType,
    mode,
    year:   String(year),
    decade,
    sort,
    size,
  });

  // The title open in the Top 100 details pane (size=100), by composite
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

  // ─── Persistence ────────────────────────────────────────────────────────
  // With no query params on first mount, restore the URL from
  // sessionStorage; explicit URL params (shared links) always win.
  const [hasHydrated, setHasHydrated] = useState(false);

  useEffect(() => {
    const hasAnyUrlParam =
      searchParams.has('mediaType') ||
      searchParams.has('mode') ||
      searchParams.has('year') ||
      searchParams.has('decade') ||
      searchParams.has('sort') ||
      searchParams.has('size');

    if (!hasAnyUrlParam) {
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (raw) {
          const saved = JSON.parse(raw) as {
            mediaType?: unknown;
            mode?:      unknown;
            year?:      unknown;
            decade?:    unknown;
            sort?:      unknown;
            size?:      unknown;
          };
          const params = new URLSearchParams();
          const savedMediaType: MediaTypeKey | null =
            saved.mediaType === 'tv' || saved.mediaType === 'movie'
              ? saved.mediaType
              : null;
          // Mode validation runs against the saved mediaType (or current
          // default 'movie' if saved was missing). We don't cross-validate
          // here — the read-time normalizer handles invalid combos.
          const savedMode =
            saved.mode === 'all-time' || saved.mode === 'year' || saved.mode === 'decade'
              ? saved.mode
              : null;
          const savedYear   = typeof saved.year === 'number' ? saved.year : null;
          const savedDecade =
            typeof saved.decade === 'number' && isDecade(saved.decade)
              ? saved.decade
              : null;
          const savedSort =
            saved.sort === 'rating' || saved.sort === 'revenue' ? saved.sort : null;
          const savedSize =
            saved.size === 10 || saved.size === 100 ? saved.size : null;

          if (savedMediaType != null) params.set('mediaType', savedMediaType);
          if (savedMode != null)      params.set('mode', savedMode);
          if (savedYear != null)      params.set('year', String(clampYear(savedYear, currentYear)));
          if (savedDecade != null)    params.set('decade', String(savedDecade));
          if (savedSort != null)      params.set('sort', savedSort);
          if (savedSize != null)      params.set('size', String(savedSize));

          if (params.toString()) {
            router.replace(`/top-movies?${params.toString()}`);
          }
        }
      } catch {
        // ignore parse / storage errors
      }
    }
    setHasHydrated(true);
    // Run once on mount; STORAGE_KEY is module-level constant, router /
    // searchParams identities are stable enough for this one-shot use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist current state. Skipped until after hydration to avoid
  // overwriting saved state with the pre-hydration default render.
  useEffect(() => {
    if (!hasHydrated) return;
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ mediaType, mode, year, decade, sort, size }),
      );
    } catch {
      // ignore quota errors
    }
  }, [hasHydrated, mediaType, mode, year, decade, sort, size]);

  // ─── Sub-views ───────────────────────────────────────────────────────────
  const isMovie = mediaType === 'movie';
  const showYearPicker   = isMovie && mode === 'year';
  const showDecadePicker = !isMovie && mode === 'decade';

  return (
    <div className="h-full flex flex-col overflow-y-auto [scrollbar-gutter:stable]">
      {/* Full page width: the Top 10 mosaic fills it (TopMoviesMosaic). The
          Top 10 may be higher than the window, and the page scrolls; the Top
          100 is as high as the room there is (min-h-0), its panes scroll. */}
      <Container className={`px-4 sm:px-6 lg:px-8 pt-8 pb-4 flex flex-col flex-1 [@media(max-height:1080px)]:pt-3 ${size === 100 ? 'min-h-0' : ''}`}>
        {/* Toolbar: one bar that wraps on narrow screens; the year / decade
            picker shows only in its mode. */}
        <div className="flex flex-wrap items-center gap-3 mb-4 shrink-0 [@media(max-height:1080px)]:mb-2">
          <h1 className="flex items-center gap-2 mr-1 text-2xl font-bold text-gray-900 dark:text-white select-none">
            <Trophy className="w-7 h-7 text-indigo-700 dark:text-amber-400" />
            Top
          </h1>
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
              min={MIN_YEAR}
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
              onChange={(n) => setQueryParams({ size: n })}
            />
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 flex flex-col">
          {error ? (
            <ErrorView
              mediaType={mediaType}
              mode={mode}
              year={year}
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
            // The Top 100 as /nest: the list on the left, the open title's
            // details on the right - the same columns as the Dashboard.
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

// ─── Mode toggle (mediaType-aware) ───────────────────────────────────────
// Movies: All-Time | Year
// TV:     All-Time | Decade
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
    <div className="inline-flex rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-gray-100/60 dark:bg-zinc-800/40">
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

// ─── Size toggle (10 / 100) ──────────────────────────────────────────────
function SizeToggle({
  size,
  onChange,
}: {
  size:     SizeKey;
  onChange: (size: SizeKey) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-gray-100/60 dark:bg-zinc-800/40">
      <ToggleButton
        active={size === 10}
        onClick={() => onChange(10)}
        icon={<LayoutGrid className="w-4 h-4" />}
        label="Top 10"
      />
      <ToggleButton
        active={size === 100}
        onClick={() => onChange(100)}
        icon={<ListOrdered className="w-4 h-4" />}
        label="Top 100"
      />
    </div>
  );
}

// Visual primitive shared by ModeToggle and SizeToggle.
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

// ─── Year picker (movies) ─────────────────────────────────────────────────
function YearPicker({
  year,
  min,
  max,
  onChange,
  disabled = false,
}: {
  year:      number;
  min:       number;
  max:       number;
  onChange:  (year: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(year));

  useEffect(() => {
    setDraft(String(year));
  }, [year]);

  function commit() {
    if (disabled) return;
    const n = parseInt(draft, 10);
    if (Number.isFinite(n)) {
      const clamped = n < min ? min : n > max ? max : n;
      setDraft(String(clamped));
      onChange(clamped);
    } else {
      setDraft(String(year));
    }
  }

  const canPrev = !disabled && year > min;
  const canNext = !disabled && year < max;

  return (
    <div
      className={
        'inline-flex items-center gap-1 rounded-lg border border-gray-200 dark:border-zinc-800 bg-white/60 dark:bg-zinc-900/60 backdrop-blur-sm shadow-sm p-1 transition-opacity duration-150 ' +
        (disabled ? 'opacity-40 cursor-not-allowed' : '')
      }
      aria-disabled={disabled || undefined}
    >
      <button
        type="button"
        onClick={() => onChange(year - 1)}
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
        className="w-20 text-center text-lg font-bold tabular-nums bg-transparent text-gray-900 dark:text-white border-0 focus:outline-none focus:ring-0 disabled:cursor-not-allowed"
      />
      <button
        type="button"
        onClick={() => onChange(year + 1)}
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

// ─── Misc sub-views ──────────────────────────────────────────────────────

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
  year:      number;
  decade:    Decade;
  message:   string;
  onRetry:   () => void;
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center min-h-[200px]">
      <AlertCircle className="w-8 h-8 text-red-500" />
      <p className="text-sm text-gray-700 dark:text-zinc-300">
        {failureLabel(mediaType, mode, year, decade)}
      </p>
      <p className="text-xs text-gray-500 dark:text-zinc-500">{message}</p>
      <Button variant="outline" onClick={onRetry}>
        Retry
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
  year:      number;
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
  year:      number,
  decade:    Decade,
): string {
  if (mediaType === 'movie') {
    return mode === 'year'
      ? `Failed to load top movies for ${year}.`
      : 'Failed to load all-time top movies.';
  }
  return mode === 'decade'
    ? `Failed to load top TV series for the ${decade}s.`
    : 'Failed to load all-time top TV series.';
}

function emptyLabel(
  mediaType: MediaTypeKey,
  mode:      ModeKey,
  year:      number,
  decade:    Decade,
): string {
  if (mediaType === 'movie') {
    return mode === 'year'
      ? `No movies found for ${year}.`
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
