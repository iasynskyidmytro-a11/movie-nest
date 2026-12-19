'use client';

import { useState } from 'react';
import { ArrowRight, Bookmark, Film, Heart, Info, Loader2, Star } from 'lucide-react';
import { performLibraryAction } from '@/lib/library-actions';
import { buildPosterUrl } from '@/lib/tmdb';
import { LibraryBadge } from '@/components/ui/library-badge';
import { formatRevenue } from './format-revenue';
import { useTopMovieStoreStatus } from './use-top-movie-store-status';
import type { SortKey, TopMovieItem } from './top-movie-card';

// ─── Top 10 mosaic ───────────────────────────────────────────────────────────
// Ten tiles filling one screen at full width (lg+), bigger for a higher place:
// #1 a 6-column frame with overview and buttons always shown, #2 a tall
// poster, #3 / #4 stacked frames, #5-#10 posters in the bottom row. That row
// is 1.516 times an upper one, which makes these tiles 2:3 on a 2K screen.
// Below `min-h` the page scrolls instead of squeezing tiles. Below lg: two
// columns, #1 across both, the rest 2:3 posters.
//
// Each tile binds to the MediaStatusStore, so an add anywhere repaints just
// that tile. Buttons (Planned before Nest, as in the details window) other
// than #1's show on hover or focus; on touch, a tap opens the details, where
// adding is possible.

type TileSize = 'hero' | 'tall' | 'wide' | 'poster';

const PLACEMENT: Record<number, string> = {
  1: 'col-span-2 aspect-video lg:aspect-auto lg:col-start-1 lg:col-end-7 lg:row-start-1 lg:row-end-3',
  2: 'aspect-[2/3] lg:aspect-auto lg:col-start-7 lg:col-end-10 lg:row-start-1 lg:row-end-3',
  3: 'aspect-[2/3] lg:aspect-auto lg:col-start-10 lg:col-end-13 lg:row-start-1',
  4: 'aspect-[2/3] lg:aspect-auto lg:col-start-10 lg:col-end-13 lg:row-start-2',
};
const POSTER_PLACEMENT = 'aspect-[2/3] lg:aspect-auto lg:col-span-2 lg:row-start-3';

const TITLE_SIZE: Record<TileSize, string> = {
  hero:   'text-2xl lg:text-4xl',
  tall:   'text-xl lg:text-2xl',
  wide:   'text-lg lg:text-xl',
  poster: 'text-base',
};

// ─── place marker ────────────────────────────────────────────────────────────
// Wreath for #1-#3 by tile size (#3 is a 'wide' tile); ring for #4-#10.
const WREATH_SIZE: Record<TileSize, string> = {
  hero:   'h-20 w-20 lg:h-[6.25rem] lg:w-[6.25rem]',
  tall:   'h-14 w-14 lg:h-[5.25rem] lg:w-[5.25rem]',
  wide:   'h-14 w-14 lg:h-[4.375rem] lg:w-[4.375rem]',
  poster: 'h-14 w-14',
};
const RING_SIZE: Record<TileSize, string> = {
  hero:   'h-9 w-9 text-[1.0625rem]',
  tall:   'h-9 w-9 text-[1.0625rem]',
  wide:   'h-9 w-9 text-[1.0625rem] lg:h-11 lg:w-11 lg:text-xl',
  poster: 'h-9 w-9 text-[1.0625rem]',
};
// Leaf fill and edge per podium place.
const WREATH_COLOR: Record<1 | 2 | 3, { leaf: string; edge: string }> = {
  1: { leaf: '#f6c945', edge: '#9a6a0c' },
  2: { leaf: '#dfe3e7', edge: '#6b737a' },
  3: { leaf: '#e8a16a', edge: '#7c3f15' },
};

// The wreath in a 100 x 100 box: a stem along a circle round the number,
// leaves in pairs on it (one leaning out, one in) and a leaf at the tip.
// This is the left branch; the right one is its mirror.
const WREATH_CX = 50;
const WREATH_CY = 52;
const WREATH_R  = 35;
const LEAF_PATH = 'M0 0Q6 -4.6 12.5 0Q6 4.6 0 0Z';

function onStem(deg: number): string {
  const rad = (deg * Math.PI) / 180;
  return `${(WREATH_CX + WREATH_R * Math.cos(rad)).toFixed(1)} ${(WREATH_CY + WREATH_R * Math.sin(rad)).toFixed(1)}`;
}

const STEM_PATH = `M${onStem(98)}A${WREATH_R} ${WREATH_R} 0 0 1 ${onStem(238)}`;
const LEAF_TRANSFORMS: string[] = [];
for (let deg = 104; deg <= 224; deg += 20) {
  for (const lean of [-38, 38]) LEAF_TRANSFORMS.push(`translate(${onStem(deg)}) rotate(${deg + 90 + lean})`);
}
LEAF_TRANSFORMS.push(`translate(${onStem(236)}) rotate(326)`);

function Wreath({ rank, className }: { rank: 1 | 2 | 3; className: string }) {
  const { leaf, edge } = WREATH_COLOR[rank];
  const branch = (
    <>
      <path d={STEM_PATH} fill="none" stroke={edge} strokeWidth={2.2} strokeLinecap="round" />
      <g fill={leaf} stroke={edge} strokeWidth={0.9}>
        {LEAF_TRANSFORMS.map((t) => (
          <path key={t} d={LEAF_PATH} transform={t} />
        ))}
      </g>
    </>
  );
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={className}>
      <circle cx={WREATH_CX} cy={WREATH_CY} r={24} fill="rgba(0,0,0,0.4)" />
      {branch}
      <g transform="translate(100 0) scale(-1 1)">{branch}</g>
      <text
        x={WREATH_CX}
        y={WREATH_CY + 1}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={36}
        fontWeight={900}
        fill={leaf}
        stroke="rgba(0,0,0,0.6)"
        strokeWidth={3}
        paintOrder="stroke"
      >
        {rank}
      </text>
    </svg>
  );
}

function RankMark({ rank, size }: { rank: number; size: TileSize }) {
  return (
    <>
      <span className="sr-only">Rank {rank}</span>
      {rank <= 3 ? (
        <Wreath
          rank={rank as 1 | 2 | 3}
          className={`absolute top-1 left-2 z-10 drop-shadow-[0_2px_4px_rgba(0,0,0,0.6)] ${WREATH_SIZE[size]}`}
        />
      ) : (
        <span
          aria-hidden="true"
          className={`absolute top-3 left-3 z-10 grid place-items-center rounded-full bg-black/35 font-black leading-none tabular-nums text-white ring-2 ring-inset ring-white/75 ${RING_SIZE[size]}`}
        >
          {rank}
        </span>
      )}
    </>
  );
}

const votesFormat = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

export type TopMoviesMosaicProps = {
  items:        TopMovieItem[];
  sort:         SortKey;
  loading:      boolean;
  onOpenDetail: (item: TopMovieItem) => void;
};

export function TopMoviesMosaic({ items, sort, loading, onOpenDetail }: TopMoviesMosaicProps) {
  return (
    <ol
      aria-busy={loading}
      className={`grid grid-cols-2 gap-3 lg:flex-1 lg:min-h-[calc(600*var(--design-px))] lg:grid-cols-12 lg:grid-rows-[1fr_1fr_1.516fr] transition-opacity duration-200 ${
        loading ? 'opacity-60' : 'opacity-100'
      }`}
    >
      {items.slice(0, 10).map((item, i) => (
        <MosaicTile key={`${item.mediaType}:${item.tmdbId}`} item={item} rank={i + 1} sort={sort} onOpenDetail={onOpenDetail} />
      ))}
    </ol>
  );
}

function MosaicTile({
  item,
  rank,
  sort,
  onOpenDetail,
}: {
  item:         TopMovieItem;
  rank:         number;
  sort:         SortKey;
  onOpenDetail: (item: TopMovieItem) => void;
}) {
  const [busy, setBusy] = useState<'nest' | 'wishlist' | null>(null);
  const { effectiveItem, publishChange } = useTopMovieStoreStatus(item);
  const inNest = effectiveItem.inLibrary && !effectiveItem.inWishList;
  const planned = effectiveItem.inWishList;
  const size: TileSize = rank === 1 ? 'hero' : rank === 2 ? 'tall' : rank <= 4 ? 'wide' : 'poster';

  // Optimistic publish to the store, rollback on `{ ok: false }` - as the
  // Top 100 rows do.
  async function addToLibrary(toWishlist: boolean) {
    if (busy) return;
    setBusy(toWishlist ? 'wishlist' : 'nest');
    const wasInLibrary = effectiveItem.inLibrary || effectiveItem.inWishList;
    const previous = {
      inLibrary:   effectiveItem.inLibrary,
      inWatchList: effectiveItem.inWatchList,
      inWishList:  effectiveItem.inWishList,
    };
    publishChange({ inLibrary: !toWishlist, inWatchList: true, inWishList: toWishlist });
    const { ok } = await performLibraryAction({
      tmdbId:    item.tmdbId,
      mediaType: item.mediaType,
      title:     item.title,
      toWishlist,
      wasInLibrary,
      onUndone:  () => publishChange(previous),
    });
    if (!ok) publishChange(previous);
    setBusy(null);
  }

  const open = () => onOpenDetail(effectiveItem);
  const poster = buildPosterUrl(item.posterPath, size === 'poster' ? 'w342' : 'w500');
  const frame = item.backdropPath
    ? buildPosterUrl(item.backdropPath, size === 'hero' ? 'w1280' : 'w780')
    : undefined;
  const rating = item.voteAverage != null ? item.voteAverage.toFixed(1) : null;
  const revenue = formatRevenue(item.revenue);
  const votes = item.voteCount != null && item.voteCount > 0 ? votesFormat.format(item.voteCount) : null;

  const btn =
    'inline-flex items-center gap-1.5 rounded-lg font-bold text-white backdrop-blur-sm ring-1 ring-inset transition-colors active:scale-95 disabled:opacity-60 disabled:cursor-wait ' +
    (size === 'hero' ? 'h-9 px-4 text-sm' : 'h-8 px-3 text-xs');

  // #1 shows the frame everywhere; #3 and #4 only from lg (a 2:3 tile below
  // it takes the poster); the rest - the poster. No frame: the poster.
  const imgSrc = size === 'hero' ? frame ?? poster : poster ?? frame;

  return (
    <li className={`relative ${PLACEMENT[rank] ?? POSTER_PLACEMENT}`}>
      {/* A clickable region rather than a <button>: the buttons inside would
          be invalid in a <button> (same as the Top 100 rows). */}
      <div
        role="button"
        tabIndex={0}
        onClick={open}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
          }
        }}
        title={`View details for ${item.title}`}
        className="group absolute inset-0 isolate overflow-hidden rounded-xl bg-gray-100 dark:bg-zinc-950 cursor-pointer ring-1 ring-gray-200 dark:ring-zinc-800/80 shadow-sm hover:shadow-xl hover:ring-2 hover:ring-indigo-400 dark:hover:ring-amber-400/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:focus-visible:ring-amber-400 transition-all duration-300"
      >
        {imgSrc ? (
          <picture>
            {size === 'wide' && frame && <source media="(min-width: 1024px)" srcSet={frame} />}
            <img
              src={imgSrc}
              alt=""
              loading={rank <= 4 ? 'eager' : 'lazy'}
              decoding="async"
              className={`absolute inset-0 -z-10 h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04] ${
                size === 'tall' || size === 'poster' ? 'object-top' : 'object-[center_25%]'
              }`}
            />
          </picture>
        ) : (
          <div className="absolute inset-0 -z-10 flex items-center justify-center text-gray-300 dark:text-zinc-700">
            <Film className="h-10 w-10" />
          </div>
        )}

        {/* Contrast for the number and the badge on top, the text below. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/60 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/90 via-black/50 to-transparent" />

        <RankMark rank={rank} size={size} />

        {(inNest || planned) && (
          <div className="absolute top-2.5 right-2.5 z-10">
            <LibraryBadge state={inNest ? 'in-nest' : 'in-wishlist'} variant="corner" />
          </div>
        )}

        <div className={`absolute inset-x-0 bottom-0 z-10 text-white ${size === 'hero' ? 'p-5 lg:p-7' : 'p-3.5 lg:p-4'}`}>
          <h3 className={`font-extrabold leading-tight tracking-tight line-clamp-2 drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)] ${TITLE_SIZE[size]}`}>
            {item.title}
          </h3>
          <p className={`mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-white/85 ${size === 'hero' ? 'text-sm lg:text-base' : 'text-xs lg:text-sm'}`}>
            {item.year && <span className="tabular-nums">{item.year}</span>}
            {sort === 'revenue' && revenue && (
              <span className="font-bold tabular-nums text-emerald-300">{revenue}</span>
            )}
            {rating && (
              <span className="inline-flex items-center gap-0.5 font-bold tabular-nums text-indigo-300 dark:text-amber-300">
                <Star className="h-3.5 w-3.5 fill-current" />
                {rating}
              </span>
            )}
            {sort === 'rating' && votes && <span className="tabular-nums">{votes} votes</span>}
          </p>
          {size === 'hero' && item.overview && (
            <p className="mt-2 hidden max-w-[72ch] text-sm leading-snug text-white/85 line-clamp-2 sm:block lg:text-base">
              {item.overview}
            </p>
          )}

          <div
            className={`mt-3 flex flex-wrap gap-2 ${
              size === 'hero'
                ? ''
                : 'pointer-events-none opacity-0 transition-opacity duration-200 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
            }`}
            role="presentation"
            onClick={(e) => e.stopPropagation()}
          >
            {!inNest && !planned && (
              <button
                type="button"
                onClick={() => void addToLibrary(true)}
                disabled={busy != null}
                aria-label={`Add ${item.title} to Planned`}
                className={`${btn} bg-sky-500/25 ring-sky-300/70 hover:bg-sky-500/40`}
              >
                {busy === 'wishlist' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Heart className="h-3.5 w-3.5" />}
                Planned
              </button>
            )}
            {!inNest && (
              <button
                type="button"
                onClick={() => void addToLibrary(false)}
                disabled={busy != null}
                aria-label={`${planned ? 'Move' : 'Add'} ${item.title} to Nest`}
                className={`${btn} bg-emerald-500/25 ring-emerald-300/70 hover:bg-emerald-500/40`}
              >
                {busy === 'nest' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : planned ? (
                  <ArrowRight className="h-3.5 w-3.5" />
                ) : (
                  <Bookmark className="h-3.5 w-3.5" />
                )}
                {planned ? 'Move to Nest' : 'Nest'}
              </button>
            )}
            <button
              type="button"
              onClick={open}
              aria-label={`View details for ${item.title}`}
              className={`${btn} bg-white/15 ring-white/35 hover:bg-white/25`}
            >
              <Info className="h-3.5 w-3.5" />
              Details
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}
