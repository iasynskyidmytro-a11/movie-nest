'use client';

import { Heart, PackagePlus, Check } from "lucide-react";
import { Button } from "@/components/ui/button";

// Library-status payload, mirrors the shape on
// `/api/collections/[id]` parts[].libraryStatus.
export type FilmLibraryStatus = {
  mediaItemId: string | null;
  userMediaId: string | null;
  inLibrary:   boolean;     // in Nest (not Wishlist)
  inWatchList: boolean;
  inWishList:  boolean;
};

export type FranchiseFilmRow = {
  tmdbId:        number;
  title:         string;
  releaseDate:   string | null;
  voteAverage:   number | null;
  libraryStatus: FilmLibraryStatus;
};

interface FranchiseFilmRowProps {
  film:        FranchiseFilmRow;
  onPreview:   (tmdbId: number, status: FilmLibraryStatus) => void;
  onAdd:       (tmdbId: number, toWishlist: boolean) => void;
  pending:     boolean;          // disable add-buttons during in-flight request
}

// One row in the right-pane films list. Clicking the title fires
// `onPreview`, so the parent pushes a movie entry onto the DeepDive stack
// (as on /people filmography). The add buttons go through the parent's
// handler (performLibraryAction).
export function FranchiseFilmRow({ film, onPreview, onAdd, pending }: FranchiseFilmRowProps) {
  const year = film.releaseDate ? film.releaseDate.substring(0, 4) : null;
  const { inLibrary, inWishList } = film.libraryStatus;

  return (
    <li className="flex items-center justify-between gap-3 py-1.5 px-2 rounded hover:bg-indigo-50 dark:hover:bg-gray-800/60 transition-colors">
      <button
        type="button"
        onClick={() => onPreview(film.tmdbId, film.libraryStatus)}
        className="flex-1 min-w-0 text-left text-sm text-gray-800 dark:text-gray-200 hover:text-indigo-700 dark:hover:text-amber-300 truncate"
      >
        <span className="font-medium">{film.title}</span>
        {year && (
          <span className="text-gray-500 dark:text-gray-400 ml-1.5">({year})</span>
        )}
      </button>

      <div className="shrink-0 flex items-center gap-2">
        {inLibrary && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <Check className="w-3.5 h-3.5" />
            In Nest
          </span>
        )}
        {inWishList && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400">
            <Heart className="w-3.5 h-3.5 fill-current" />
            Planned
          </span>
        )}
        {!inLibrary && !inWishList && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => onAdd(film.tmdbId, false)}
              className="h-7 px-2 text-xs bg-white dark:bg-zinc-800 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-400/10 border-emerald-500 dark:border-emerald-400"
            >
              <PackagePlus className="w-3.5 h-3.5 mr-1" />
              Nest
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => onAdd(film.tmdbId, true)}
              className="h-7 px-2 text-xs bg-white dark:bg-zinc-800 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-400/10 border-sky-500 dark:border-sky-400"
            >
              <Heart className="w-3.5 h-3.5 mr-1" />
              Planned
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
