'use client';

import React from 'react';
import { Button } from '@/components/ui/button';
import type { MovieFromSearch } from '@/types/movie';
import { Star, Check, Bookmark, Heart, Info, Film, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { buildPosterUrl } from '@/lib/tmdb';
import { LibraryBadge } from '@/components/ui/library-badge';
import { IN_NEST_TINT_SOFT, IN_WISHLIST_TINT_SOFT } from '@/lib/library-tint';

type Props = {
  movie: MovieFromSearch;
  isAdded: boolean;
  isInWishlist: boolean;
  onAddToNest: () => void;
  onAddToWishlist: () => void;
  onViewDetails?: () => void;
  view?: 'list' | 'grid';
  // When true, Add clicks play a red "blocked" animation instead of the
  // green check, and the parent's handler still runs (it shows a destructive
  // toast). /discover sets it when the library status prefetch failed: its
  // `wasInLibrary` would be wrong, so the parent refuses the mutation.
  mutationDisabled?: boolean;
  // Dense variant:
  //   `view='list'`: half-height row (h-52 → h-28) for the franchise films
  //   list, without the plot row and with tighter padding.
  //   `view='grid'`: narrow poster cards (the /people filmography, seven in
  //   a row): smaller hover buttons with short labels ("Nest", "Planned",
  //   "Details"), since the full ones wrap under ~240px; tooltips and
  //   aria-labels keep the full text. Poster w342 at 1x, w500 on denser
  //   screens - enough for cards about 130-275 CSS px wide.
  compact?: boolean;
  // One line under the year / rating row, grid view only: what the list
  // this card sits in wants to say about the title (on /people - the
  // person's role in it). Cut with an ellipsis; the full text is the
  // element's tooltip.
  caption?: string;
  // Grid view only: leave out the Movie / Series tag after the rating. The
  // /people filmography sets it - its cards are narrow, and the tag repeated
  // on every poster added noise.
  hideType?: boolean;
};

export function MovieCard({ movie, isAdded, isInWishlist, onAddToNest, onAddToWishlist, onViewDetails, view = 'list', mutationDisabled = false, compact = false, caption, hideType = false }: Props) {
  const { title } = movie;

  // TMDb-first field resolution
  const poster      = buildPosterUrl(movie.posterPath) ?? movie.poster ?? null;
  const plot        = movie.overview || movie.plot || null;
  const imdbRating  = movie.tmdbRating != null ? movie.tmdbRating.toFixed(1) : movie.imdbRating ?? null;
  const year        = movie.year ?? (movie.releaseDate ? movie.releaseDate.substring(0, 4) : null) ?? null;
  const type        = movie.mediaType === 'tv' ? 'series' : movie.mediaType === 'movie' ? 'movie' : movie.type ?? null;

  // "Owned" tint, list view ONLY: a soft emerald wash for Nest titles (sky
  // for Planned), like FilmoCard on /people, so a quick scroll-scan picks
  // out library items without reading each badge.
  const isInNest = isAdded && !isInWishlist;

  const cleanPlot = plot && plot !== 'N/A' ? plot : null;

  const [imgError, setImgError] = React.useState(false);
  const [nestAdded, setNestAdded] = React.useState(false);
  const [wishAdded, setWishAdded] = React.useState(false);
  // Failure-overlay flag: shows a red X for ~1s when the mutation is
  // refused (`mutationDisabled === true`). Mutually exclusive with the
  // green-check overlays in `handleAdd…` below.
  const [addBlocked, setAddBlocked] = React.useState(false);

  function handleAddToNest() {
    if (mutationDisabled) {
      setAddBlocked(true);
      setTimeout(() => setAddBlocked(false), 1000);
      onAddToNest(); // parent still fires (e.g. destructive toast)
      return;
    }
    setNestAdded(true);
    setTimeout(() => setNestAdded(false), 1000);
    onAddToNest();
  }

  function handleAddToWishlist() {
    if (mutationDisabled) {
      setAddBlocked(true);
      setTimeout(() => setAddBlocked(false), 1000);
      onAddToWishlist();
      return;
    }
    setWishAdded(true);
    setTimeout(() => setWishAdded(false), 1000);
    onAddToWishlist();
  }

  if (view === 'grid') {
    const showAddNestLabel = isAdded && !isInWishlist;
    const showWishlistLabel = isInWishlist;
    const overlayButtonSize = compact
      ? 'gap-1.5 px-2.5 py-1.5 text-xs'
      : 'gap-2 px-4 py-2.5 text-sm [@media(max-height:1080px)]:text-xs';
    const nestLabel = compact ? 'Nest' : isInWishlist ? 'Move to Nest' : 'Add to Nest';
    return (
      <div className="group relative aspect-[2/3] overflow-hidden rounded-xl bg-gray-100 dark:bg-zinc-950 ring-1 ring-gray-200 dark:ring-zinc-800/80 shadow-sm hover:shadow-xl hover:ring-2 hover:ring-indigo-400 dark:hover:ring-amber-400/60 transition-all duration-300">
        {/* Added confirmation overlay — flashes briefly on success */}
        <AnimatePresence>
          {(nestAdded || wishAdded) && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className={`absolute inset-0 z-30 flex items-center justify-center rounded-xl ${wishAdded ? 'bg-sky-600/85' : 'bg-emerald-600/85'}`}
            >
              <motion.div
                initial={{ scale: 0, rotate: -20 }}
                animate={{ scale: 1, rotate: 0 }}
                exit={{ scale: 0 }}
                transition={{ type: 'spring', stiffness: 400, damping: 20 }}
              >
                <Check className="w-14 h-14 text-white stroke-[3]" />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Blocked-mutation overlay — same shape/timing as the success
            overlay above but red bg + X icon. Fires when `mutationDisabled`
            is true (e.g. library status unavailable on /discover). */}
        <AnimatePresence>
          {addBlocked && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="absolute inset-0 z-30 flex items-center justify-center rounded-xl bg-red-600/85"
            >
              <motion.div
                initial={{ scale: 0, rotate: -20 }}
                animate={{ scale: 1, rotate: 0 }}
                exit={{ scale: 0 }}
                transition={{ type: 'spring', stiffness: 400, damping: 20 }}
              >
                <X className="w-14 h-14 text-white stroke-[3]" />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {poster && poster !== 'N/A' && !imgError ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={poster}
            srcSet={compact && movie.posterPath ? `${buildPosterUrl(movie.posterPath, 'w342')} 1x, ${buildPosterUrl(movie.posterPath, 'w500')} 2x` : undefined}
            alt={title}
            loading="lazy"
            decoding="async"
            className="absolute inset-0 w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.06]"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-gray-300 dark:text-zinc-700">
            <Film className="w-10 h-10" />
          </div>
        )}

        {/* Top gradient — gives badges contrast over any poster */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/65 via-black/25 to-transparent" />
        {/* Bottom gradient — title block stays legible */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/95 via-black/65 to-transparent" />

        {(showAddNestLabel || showWishlistLabel) && (
          <div className="absolute top-1.5 right-1.5 z-10">
            <LibraryBadge state={showAddNestLabel ? "in-nest" : "in-wishlist"} variant="corner" />
          </div>
        )}

        {/* Bottom info — title + year + rating, always visible */}
        <div className="absolute inset-x-0 bottom-0 z-10 px-3 pb-2.5 pt-6">
          <h3 className="text-sm font-bold text-white tracking-tight leading-tight line-clamp-2 drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)]">
            {title || 'Untitled'}
          </h3>
          <div className="mt-1 flex items-center gap-2.5 text-xs">
            {year && year !== 'N/A' && (
              <span className="font-semibold text-white/85 tabular-nums">{year}</span>
            )}
            {imdbRating && imdbRating !== 'N/A' && (
              <span className="inline-flex items-center gap-0.5 font-bold text-amber-300">
                <Star className="w-3 h-3 fill-current" />
                <span className="tabular-nums">{imdbRating}</span>
              </span>
            )}
            {type && !hideType && (
              <span className="px-1 py-0.5 rounded bg-white/15 text-white text-[0.625rem] uppercase tracking-wide">
                {type}
              </span>
            )}
          </div>
          {caption && (
            <p className="mt-1 text-xs text-white/80 truncate" title={caption}>
              {caption}
            </p>
          )}
        </div>

        {/* Centered hover overlay — large action buttons. pointer-events
            stays off in idle state so the card itself remains inert until
            the user actually hovers and the buttons fade in. */}
        <div className="absolute inset-0 z-20 flex items-center justify-center opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-200">
          <div className="absolute inset-0 bg-black/45 backdrop-blur-[1px]" />
          {/* Title — pinned to the top of the card on hover */}
          <h3 className="absolute top-2 inset-x-0 px-3 text-center text-base font-bold text-white tracking-tight leading-tight line-clamp-2 drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
            {title || 'Untitled'}
          </h3>
          {/* Action stack */}
          <div className="relative flex flex-col gap-2 w-[80%] max-w-[13.75rem]">
            {/* Primary slot — In Nest label OR Move/Add to Nest */}
            {showAddNestLabel ? (
              <LibraryBadge state="in-nest" variant={compact ? "overlayCompact" : "overlay"} />
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleAddToNest();
                }}
                title={isInWishlist ? 'Move to Nest' : 'Add to Nest'}
                aria-label={`${isInWishlist ? 'Move' : 'Add'} ${title} to Nest`}
                className={`inline-flex items-center justify-center ${overlayButtonSize} rounded-lg font-bold uppercase tracking-wide border border-emerald-500 bg-white/95 text-emerald-600 hover:bg-emerald-50 dark:border-emerald-400 dark:bg-zinc-900/90 dark:text-emerald-400 dark:hover:bg-emerald-950 backdrop-blur-sm active:scale-95 transition-all duration-150 shadow-lg`}
              >
                {nestAdded ? (
                  <Check className="w-4 h-4 stroke-[3]" />
                ) : (
                  <Bookmark className="w-4 h-4 fill-current" />
                )}
                {nestLabel}
              </button>
            )}

            {/* Secondary slot — only when not yet in Nest */}
            {!showAddNestLabel &&
              (showWishlistLabel ? (
                <LibraryBadge state="in-wishlist" variant={compact ? "overlayCompact" : "overlay"} />
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleAddToWishlist();
                  }}
                  title="Add to Planned"
                  aria-label={`Add ${title} to Planned`}
                  className={`inline-flex items-center justify-center ${overlayButtonSize} rounded-lg font-bold uppercase tracking-wide bg-white/95 text-sky-600 hover:bg-sky-50 dark:bg-zinc-900/90 dark:text-sky-400 dark:hover:bg-[color-mix(in_srgb,theme(colors.sky.400)_10%,theme(colors.zinc.900))] border border-sky-500 dark:border-sky-400 backdrop-blur-sm active:scale-95 transition-all duration-150 shadow-lg`}
                >
                  {wishAdded ? (
                    <Check className="w-4 h-4 stroke-[3]" />
                  ) : (
                    <Heart className="w-4 h-4" />
                  )}
                  {compact ? 'Planned' : 'Add to Planned'}
                </button>
              ))}

            {/* Tertiary slot — View Details (only when handler provided) */}
            {onViewDetails && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onViewDetails();
                }}
                title="View Details"
                aria-label={`View details for ${title}`}
                className={`inline-flex items-center justify-center ${compact ? 'gap-1.5 px-2.5 py-1.5' : 'gap-2 px-4 py-2'} rounded-lg text-xs font-bold uppercase tracking-wide bg-white/15 text-white hover:bg-white/25 border border-white/30 backdrop-blur-sm active:scale-95 transition-all duration-150 shadow-md`}
              >
                <Info className="w-3.5 h-3.5" />
                {compact ? 'Details' : 'View Details'}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`relative flex ${compact ? 'h-28' : 'h-52'} rounded-xl overflow-hidden ${isInNest ? IN_NEST_TINT_SOFT : isInWishlist ? IN_WISHLIST_TINT_SOFT : 'bg-white dark:bg-[#1A1A1A]'} border border-gray-200 dark:border-white/10 hover:border-indigo-500 dark:hover:border-yellow-300 transition-colors`}>
      <AnimatePresence>
        {(nestAdded || wishAdded) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className={`absolute inset-0 z-20 flex items-center justify-center rounded-xl ${wishAdded ? 'bg-sky-600/85' : 'bg-emerald-600/85'}`}
          >
            <motion.div
              initial={{ scale: 0, rotate: -20 }}
              animate={{ scale: 1, rotate: 0 }}
              exit={{ scale: 0 }}
              transition={{ type: 'spring', stiffness: 400, damping: 20 }}
            >
              <Check className="w-14 h-14 text-white stroke-[3]" />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Blocked-mutation overlay (list view) — see grid view above for
          rationale. Red bg + X icon, same timing as the success overlay. */}
      <AnimatePresence>
        {addBlocked && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-red-600/80"
          >
            <motion.div
              initial={{ scale: 0, rotate: -20 }}
              animate={{ scale: 1, rotate: 0 }}
              exit={{ scale: 0 }}
              transition={{ type: 'spring', stiffness: 400, damping: 20 }}
            >
              <X className="w-14 h-14 text-white stroke-[3]" />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Poster — narrower in compact mode so the 2:3 image fits the
          half-height card without cropping. A click does what View
          Details does. */}
      <div
        className={`${compact ? 'w-[4.6875rem]' : 'w-36'} shrink-0 bg-gray-100 dark:bg-[#141414] ${onViewDetails ? 'cursor-pointer' : ''}`}
        onClick={onViewDetails}
        role={onViewDetails ? 'button' : undefined}
        tabIndex={onViewDetails ? 0 : undefined}
        onKeyDown={onViewDetails ? (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onViewDetails();
          }
        } : undefined}
        aria-label={onViewDetails ? `View details for ${title}` : undefined}
      >
        {poster && poster !== 'N/A' && !imgError ? (
          // Raw `<img>`, like the grid view: the poster loads from TMDB's CDN
          // instead of going through next/image's server-side optimizer.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={poster}
            alt={title}
            className="w-full h-full object-cover"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center p-2 text-center text-xs text-gray-400 dark:text-white/30 leading-tight">
            {title}
          </div>
        )}
      </div>

      {/* Content */}
      <div className={`flex-1 min-w-0 flex flex-col justify-between ${compact ? 'p-2' : 'p-4'} overflow-hidden`}>

        {/* Row 1: title + rating (default mode); title-only in compact —
            rating gets moved to row 2 after the type badge to free a line
            for the cramped half-height card. */}
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-bold text-base text-gray-900 dark:text-white leading-snug line-clamp-2">
            {title || 'Untitled'}
          </h3>
          {!compact && (imdbRating && imdbRating !== 'N/A' ? (
            <span className="flex items-center gap-1 text-base font-bold text-indigo-700 dark:text-amber-500 shrink-0">
              <Star className="w-4 h-4 fill-indigo-700 text-indigo-700 dark:fill-amber-500 dark:text-amber-500" />
              {imdbRating}
            </span>
          ) : (
            <span className="text-sm text-gray-300 dark:text-zinc-600 shrink-0">-</span>
          ))}
        </div>

        {/* Row 2: year + type (+ rating in compact mode) */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-gray-500 dark:text-zinc-400">
          {year && year !== 'N/A' && (
            <span className="font-semibold text-gray-700 dark:text-zinc-300">{year}</span>
          )}
          {type && (
            <span className="px-1.5 py-0.5 rounded-md bg-indigo-100 dark:bg-zinc-800 text-indigo-700 dark:text-amber-400 text-xs font-medium capitalize">
              {type}
            </span>
          )}
          {compact && (imdbRating && imdbRating !== 'N/A' ? (
            <span className="flex items-center gap-1 text-xs font-bold text-indigo-700 dark:text-amber-500">
              <Star className="w-3 h-3 fill-indigo-700 text-indigo-700 dark:fill-amber-500 dark:text-amber-500" />
              {imdbRating}
            </span>
          ) : (
            <span className="text-xs text-gray-300 dark:text-zinc-600">-</span>
          ))}
        </div>

        {/* Row 3: plot — hidden in compact mode (no vertical room) */}
        {!compact && (
          <div className="flex-1 overflow-hidden my-1">
            {cleanPlot ? (
              <p className="text-sm text-gray-700 dark:text-zinc-300 leading-relaxed line-clamp-3">
                {cleanPlot}
              </p>
            ) : (
              <p className="text-sm text-gray-400 dark:text-zinc-600 italic">No description available.</p>
            )}
          </div>
        )}

        {/* Row 4: buttons */}
        <div className="flex items-center justify-between gap-2">
          {/* Left: View Details — same place in both modes; compact
              uses tighter sizing to fit the half-height card. */}
          <div>
            {onViewDetails && (
              <Button
                size="sm"
                variant="outline"
                onClick={onViewDetails}
                className={`${compact ? 'h-6 text-xs px-2 gap-1' : 'h-8 text-sm px-3 gap-1.5'} bg-transparent border-gray-400 text-gray-700 hover:bg-gray-100 hover:text-gray-900 dark:border-white/50 dark:text-white dark:hover:bg-white/10 dark:hover:text-white`}
              >
                <Info className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
                View Details
              </Button>
            )}
          </div>
          {/* Right: Nest / Wishlist actions */}
          <div className="flex gap-2">
            {isAdded && !isInWishlist ? (
              <LibraryBadge state="in-nest" variant="inline" />
            ) : isAdded && isInWishlist ? (
              <>
                <Button size="sm" onClick={handleAddToNest} className="h-8 text-sm px-3 border border-emerald-500 bg-background text-emerald-600 hover:bg-emerald-50 dark:border-emerald-400 dark:text-emerald-400 dark:hover:bg-emerald-400/10">
                  {nestAdded ? '✓' : '+ Move to Nest'}
                </Button>
                <LibraryBadge state="in-wishlist" variant="inline" />
              </>
            ) : (
              <>
                <Button size="sm" onClick={handleAddToNest} className="h-8 text-sm px-3 border border-emerald-500 bg-background text-emerald-600 hover:bg-emerald-50 dark:border-emerald-400 dark:text-emerald-400 dark:hover:bg-emerald-400/10">
                  {nestAdded ? '✓' : '+ Nest'}
                </Button>
                <Button size="sm" variant="outline" onClick={handleAddToWishlist} className="h-8 text-sm px-3 border-sky-500 text-sky-600 hover:bg-sky-50 dark:border-sky-400 dark:text-sky-400 dark:hover:bg-sky-400/10">
                  {wishAdded ? '✓' : '+ Planned'}
                </Button>
              </>
            )}
          </div>
        </div>

      </div>

    </div>
  );
}
