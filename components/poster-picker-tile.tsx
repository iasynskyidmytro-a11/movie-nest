'use client';

import { memo } from 'react';
import { Loader2, Check } from 'lucide-react';
import { buildPosterUrl } from '@/lib/tmdb-image';

// One tile of the poster picker grid, shared by `poster-picker-modal.tsx`
// and `franchises/franchise-poster-picker-modal.tsx`. Memoized so a click
// re-renders only the affected tile, not all 40-50.
//
// That holds only while props stay stable: `filePath` / `iso639_1` come from
// the loaded list, `isCurrent` / `isSaving` flip only on the clicked tile,
// and `onSelect` MUST be a stable reference (parent: useCallback + ref).

export type PosterPickerTileProps = {
  filePath:  string;
  iso639_1:  string | null;
  isCurrent: boolean;
  isSaving:  boolean;
  // Must be stable (see above). The parent's handler may also take `null`
  // (Reset); the tile always passes a string. It saves the choice and deals
  // with a failed save itself.
  onSelect:  (filePath: string) => Promise<void>;
};

function PosterPickerTileImpl({
  filePath,
  iso639_1,
  isCurrent,
  isSaving,
  onSelect,
}: PosterPickerTileProps) {
  return (
    <li>
      <button
        type="button"
        onClick={() => void onSelect(filePath)}
        disabled={isSaving || isCurrent}
        className={`relative w-full aspect-[2/3] rounded-lg overflow-hidden bg-gray-100 dark:bg-zinc-950 ring-2 transition-all
          ${isCurrent
            ? 'ring-emerald-500 dark:ring-emerald-400 cursor-default'
            : 'ring-transparent hover:ring-indigo-400 dark:hover:ring-amber-400 cursor-pointer'}
          ${isSaving ? 'opacity-60' : ''}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={buildPosterUrl(filePath, 'w342')}
          alt={`Poster variant ${iso639_1 ?? 'textless'}`}
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover"
        />
        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[0.625rem] font-bold uppercase tracking-wider bg-black/70 text-white backdrop-blur-sm">
          {iso639_1 ?? 'no text'}
        </span>
        {isCurrent && (
          <span className="absolute top-1.5 right-1.5 inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-500 text-white shadow">
            <Check className="w-4 h-4 stroke-[3]" />
          </span>
        )}
        {isSaving && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/40">
            <Loader2 className="w-6 h-6 animate-spin text-white" />
          </div>
        )}
      </button>
    </li>
  );
}

export const PosterPickerTile = memo(PosterPickerTileImpl);
