'use client';

import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type MissingFilm = { tmdbId: number; title: string; year: string };

const TICK_COLOR = {
  Nest:    'accent-emerald-700 dark:accent-emerald-400',
  Planned: 'accent-sky-700 dark:accent-sky-400',
};

interface AddMissingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listName: keyof typeof TICK_COLOR;
  franchise: string;
  films: MissingFilm[];
  onConfirm: (tmdbIds: Set<number>) => void;
}

export function AddMissingDialog({ open, onOpenChange, ...choice }: AddMissingDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-2xl [@media(min-width:1780px)_and_(min-height:1530px)]:max-w-[740px] bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700">
        <Choice {...choice} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

// Mounted anew with every opening, so every opening starts with all films ticked.
function Choice({ listName, franchise, films: missing, onConfirm }: Omit<AddMissingDialogProps, 'open' | 'onOpenChange'>) {
  // The films of the moment it opened: a confirmed film stops being missing at
  // once, and the list must not empty itself while the window fades out.
  const [films] = useState(missing);
  const [ticked, setTicked] = useState(() => new Set(films.map((f) => f.tmdbId)));

  const toggle = (tmdbId: number) => setTicked((before) => {
    const next = new Set(before);
    if (!next.delete(tmdbId)) next.add(tmdbId);
    return next;
  });

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle className="text-indigo-700 dark:text-amber-400">
          {ticked.size === 0
            ? 'No films selected'
            : `Add ${ticked.size} film${ticked.size === 1 ? '' : 's'} to ${listName}?`}
        </AlertDialogTitle>
        <AlertDialogDescription className="text-gray-700 dark:text-zinc-300">
          Released films of {franchise} that are in neither your Nest nor your Planned list. Untick the ones to leave out.
        </AlertDialogDescription>
      </AlertDialogHeader>

      <ul
        aria-label="Films to add"
        className="max-h-[min(45vh,24rem)] overflow-y-auto overscroll-contain rounded-lg border border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-950/40 divide-y divide-gray-200/80 dark:divide-zinc-800 [scrollbar-width:thin]"
      >
        {films.map((film) => {
          const isTicked = ticked.has(film.tmdbId);
          return (
            <li key={film.tmdbId}>
              <label className="flex items-center gap-3 px-3.5 py-2 text-sm cursor-pointer hover:bg-indigo-100 dark:hover:bg-zinc-800 transition-colors duration-100">
                <input
                  type="checkbox"
                  checked={isTicked}
                  onChange={() => toggle(film.tmdbId)}
                  className={`w-4 h-4 shrink-0 cursor-pointer ${TICK_COLOR[listName]}`}
                />
                <span className={`flex-1 min-w-0 break-words ${isTicked ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-500 dark:text-zinc-400'}`}>
                  {film.title}
                </span>
                <span className="shrink-0 tabular-nums text-gray-600 dark:text-zinc-400">{film.year}</span>
              </label>
            </li>
          );
        })}
      </ul>

      <AlertDialogFooter>
        <AlertDialogCancel className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 hover:bg-gray-200 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700">
          Cancel
        </AlertDialogCancel>
        <AlertDialogAction
          disabled={ticked.size === 0}
          onClick={() => onConfirm(ticked)}
          className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-500"
        >
          Add to {listName}
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}
