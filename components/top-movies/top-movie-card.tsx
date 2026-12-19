'use client';

import { useState } from 'react';
import { performLibraryAction } from '@/lib/library-actions';
import { buildPosterUrl } from '@/lib/tmdb';
import {
  Loader2,
  Star,
  Film,
  Bookmark,
  Heart,
  Info,
  CalendarClock,
} from 'lucide-react';
import { formatRevenue } from './format-revenue';
import { LibraryBadge } from '@/components/ui/library-badge';
import { formatReleaseDate, releaseCountdown } from '@/lib/release-date-labels';
import type { MediaTypeKey } from '@/lib/media-item-service';

export type SortKey = 'rating' | 'revenue';

export type TopMovieItem = {
  tmdbId: number;
  // Set per item by the server's toTopMovieItem mapper; composite identity
  // (DeepDive push, status-event matching) needs it. Collection parts are
  // always 'movie' (belongs_to_collection is movie-only).
  mediaType: MediaTypeKey;
  title: string;
  year: string | null;
  posterPath: string | null;
  // Sent by the top endpoints (the Top 10 mosaic's wide tiles use it);
  // optional because other surfaces build TopMovieItems without one.
  backdropPath?: string | null;
  voteAverage: number | null;
  voteCount: number | null;
  ratingRank: number | null;
  revenueRank: number | null;
  revenue: number | null;
  overview: string | null;
  inWatchList: boolean;
  inWishList: boolean;
  inLibrary: boolean;
  userMediaId: string | null;
};

export type TopByYearResponse = {
  year: string;
  sort: SortKey;
  items: TopMovieItem[];
};

export type TopMovieCardProps = {
  // Optional — top-by-year passes 1..10 (ranked podium). Contexts that
  // surface unranked lists (e.g. a chronological franchise grid) omit it
  // and the rank-corner badge isn't rendered at all.
  rank?: number;
  item: TopMovieItem;
  sort: SortKey;
  onChange: (changes: Partial<TopMovieItem>) => void;
  onOpenDetail: () => void;
  onLibraryChange?: () => void;
  // A film not out yet (the coming parts of a franchise in the DeepDive
  // window): a "Coming" tag on the poster, the release date and the time
  // left in place of the year and rating, and Planned as the only add - an
  // unreleased film cannot be in Nest yet, as on the /franchises pane.
  upcoming?: { releaseDate: string | null };
};

export function TopMovieCard({
  rank,
  item,
  sort,
  onChange,
  onOpenDetail,
  onLibraryChange,
  upcoming,
}: TopMovieCardProps) {
  const [busy, setBusy] = useState<'nest' | 'wishlist' | null>(null);

  const showBadgeNest = item.inLibrary && !item.inWishList;
  const showBadgeWishlist = item.inWishList;

  async function addToLibrary(toWishlist: boolean) {
    if (busy) return;
    setBusy(toWishlist ? 'wishlist' : 'nest');

    const wasInLibrary = item.inLibrary || item.inWishList;
    const previous = {
      inLibrary:   item.inLibrary,
      inWatchList: item.inWatchList,
      inWishList:  item.inWishList,
    };
    onChange({
      inLibrary:   !toWishlist,
      inWatchList: true,
      inWishList:  toWishlist,
    });

    const { ok } = await performLibraryAction({
      tmdbId:       item.tmdbId,
      mediaType:    item.mediaType,
      title:        item.title,
      toWishlist,
      wasInLibrary,
      onUndone: () => {
        onChange(previous);
        onLibraryChange?.();
      },
    });

    if (ok) {
      onLibraryChange?.();
    } else {
      onChange(previous);
    }
    setBusy(null);
  }

  // Medal palette for the podium; plain white for ranks 4–10. The drop
  // shadow keeps the number legible against any poster.
  const rankColor =
    rank === 1
      ? 'text-amber-300'
      : rank === 2
        ? 'text-zinc-100'
        : rank === 3
          ? 'text-orange-300'
          : 'text-white/95';

  return (
    <li className="group relative aspect-[2/3] overflow-hidden rounded-xl bg-gray-100 dark:bg-zinc-950 ring-1 ring-gray-200 dark:ring-zinc-800/80 shadow-sm hover:shadow-xl hover:ring-2 hover:ring-indigo-400 dark:hover:ring-amber-400/60 transition-all duration-300">
      {item.posterPath ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={buildPosterUrl(item.posterPath)}
          alt={item.title}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.06]"
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-gray-300 dark:text-zinc-700">
          <Film className="w-10 h-10" />
        </div>
      )}

      {/* Top gradient — gives the rank/badges contrast over any poster */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/65 via-black/25 to-transparent" />
      {/* Bottom gradient — title block stays legible */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/95 via-black/65 to-transparent" />

      {/* Rank — top-left, only when caller supplied one. Unranked grids
          (e.g. chronological franchise) leave the corner empty. */}
      {rank != null && (
        <span
          className={`absolute top-1.5 left-2.5 z-10 font-black text-[2rem] leading-none tabular-nums drop-shadow-[0_2px_4px_rgba(0,0,0,0.7)] ${rankColor}`}
          aria-label={`Rank ${rank}`}
        >
          {rank}
        </span>
      )}

      {upcoming && (
        <span className="absolute top-1.5 left-1.5 z-10 inline-flex items-center gap-1 text-[0.625rem] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md leading-none shadow-md cursor-default bg-indigo-600 text-white dark:bg-amber-400 dark:text-black">
          <CalendarClock className="w-2.5 h-2.5 stroke-[3]" />
          Coming
        </span>
      )}

      {/* Top-right — status badge (only when item is already in library) */}
      {(showBadgeNest || showBadgeWishlist) && (
        <div className="absolute top-1.5 right-1.5 z-10 flex flex-col items-end gap-1">
          {showBadgeNest    && <LibraryBadge state="in-nest"     variant="corner" />}
          {showBadgeWishlist && <LibraryBadge state="in-wishlist" variant="corner" />}
        </div>
      )}

      {/* Centered hover overlay — always present so View Details is
          reachable on every card. The two action slots swap to passive
          labels when the corresponding action has already been taken
          (e.g. "Planned" replaces the wishlist button after add). */}
      <div className="absolute inset-0 z-20 flex items-center justify-center opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-200">
        {/* Darkening backdrop for contrast */}
        <div className="absolute inset-0 bg-black/45 backdrop-blur-[1px]" />
        {/* Title pinned to the top on hover, as in MovieCard's overlay. */}
        <h3 className="absolute top-2 inset-x-0 px-3 text-center text-base font-bold text-white tracking-tight leading-tight line-clamp-2 drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
          {item.title}
        </h3>
        {/* Action stack */}
        <div className="relative flex flex-col gap-2 w-[80%] max-w-[13.75rem]">
          {/* Primary slot - the "In Nest" status label, or the Move/Add
              to Nest button. */}
          {showBadgeNest ? (
            <LibraryBadge state="in-nest" variant="overlay" />
          ) : upcoming ? null : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void addToLibrary(false);
              }}
              disabled={busy != null}
              title={showBadgeWishlist ? 'Move to Nest' : 'Add to Nest'}
              aria-label={`${showBadgeWishlist ? 'Move' : 'Add'} ${item.title} to Nest`}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm [@media(max-height:1080px)]:text-xs font-bold uppercase tracking-wide border border-emerald-500 bg-white/95 text-emerald-600 hover:bg-emerald-50 dark:border-emerald-400 dark:bg-zinc-900/90 dark:text-emerald-400 dark:hover:bg-emerald-950 backdrop-blur-sm active:scale-95 disabled:opacity-60 disabled:cursor-wait transition-all duration-150 shadow-lg"
            >
              {busy === 'nest' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Bookmark className="w-4 h-4 fill-current" />
              )}
              {showBadgeWishlist ? 'Move to Nest' : 'Add to Nest'}
            </button>
          )}

          {/* Secondary slot — only when not yet in Nest. Either the
              "Planned" label (state B) or Add to Planned (state A). */}
          {!showBadgeNest &&
            (showBadgeWishlist ? (
              <LibraryBadge state="in-wishlist" variant="overlay" />
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void addToLibrary(true);
                }}
                disabled={busy != null}
                title="Add to Planned"
                aria-label={`Add ${item.title} to Planned`}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm [@media(max-height:1080px)]:text-xs font-bold uppercase tracking-wide bg-white/95 text-sky-600 hover:bg-sky-50 dark:bg-zinc-900/90 dark:text-sky-400 dark:hover:bg-[color-mix(in_srgb,theme(colors.sky.400)_10%,theme(colors.zinc.900))] border border-sky-500 dark:border-sky-400 backdrop-blur-sm active:scale-95 disabled:opacity-60 disabled:cursor-wait transition-all duration-150 shadow-lg"
              >
                {busy === 'wishlist' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Heart className="w-4 h-4" />
                )}
                Add to Planned
              </button>
            ))}

          {/* Tertiary slot — always-visible View Details */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDetail();
            }}
            title="View Details"
            aria-label={`View details for ${item.title}`}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wide bg-white/15 text-white hover:bg-white/25 border border-white/30 backdrop-blur-sm active:scale-95 transition-all duration-150 shadow-md"
          >
            <Info className="w-3.5 h-3.5" />
            View Details
          </button>
        </div>
      </div>

      {/* Bottom info — title + year + rating, always visible */}
      <div className="absolute inset-x-0 bottom-0 z-10 px-3 pb-2.5 pt-6">
        <h3 className="text-sm font-bold text-white tracking-tight leading-tight line-clamp-2 drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)]">
          {item.title}
        </h3>
        {upcoming ? (
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 text-xs">
            <span className="font-semibold text-white/85 tabular-nums">
              {formatReleaseDate(upcoming.releaseDate)}
            </span>
            {upcoming.releaseDate && (
              <span className="font-bold text-indigo-300 dark:text-amber-300">
                {releaseCountdown(upcoming.releaseDate)}
              </span>
            )}
          </div>
        ) : sort === 'rating' ? (
          <div className="mt-1 flex items-center gap-2.5 text-xs">
            {item.year && (
              <span className="font-semibold text-white/85 tabular-nums">
                {item.year}
              </span>
            )}
            {item.voteAverage != null && (
              <span className="inline-flex items-center gap-0.5 font-bold text-indigo-300 dark:text-amber-300">
                <Star className="w-3 h-3 fill-current" />
                <span className="tabular-nums">
                  {item.voteAverage.toFixed(1)}
                </span>
              </span>
            )}
          </div>
        ) : (
          // Revenue tab: rating left, revenue right. The rank corner already
          // shows box-office order, so the row shows the rating instead.
          // "Box Office" when revenue is missing.
          <div className="mt-1 flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-0.5 font-bold text-indigo-300 dark:text-amber-300">
              <Star className="w-3 h-3 fill-current" />
              <span className="tabular-nums">
                {item.voteAverage != null ? item.voteAverage.toFixed(1) : '-'}
              </span>
            </span>
            <span className="text-right tabular-nums font-bold text-emerald-300">
              {formatRevenue(item.revenue) || 'Box Office'}
            </span>
          </div>
        )}
      </div>
    </li>
  );
}
