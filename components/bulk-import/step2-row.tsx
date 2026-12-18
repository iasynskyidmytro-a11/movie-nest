'use client';

import { Trash2, Undo2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { LibraryBadge } from '@/components/ui/library-badge';
import { type Confidence } from '@/lib/bulk-import-parser';
import type { EditableItem, PreviewResult } from '@/components/bulk-import/bulk-import-types';

export function Step2Row({
  item,
  preview,
  onPatch,
  onRemove,
}: {
  item: EditableItem;
  preview: PreviewResult | undefined;
  onPatch: (patch: Partial<EditableItem>) => void;
  onRemove: () => void;
}) {
  // `alreadyIn` rows are locked: re-importing is a no-op (the server reports
  // 'already-in-library') and the import never moves existing rows between
  // Nest and Wishlist, so edits here would not reach the library entry.
  const isLocked = preview?.alreadyIn === 'nest' || preview?.alreadyIn === 'wishlist';

  const titleInvalid = item.title.trim().length === 0;
  const yearInvalid =
    item.year != null &&
    (!Number.isInteger(item.year) || item.year < 1888 || item.year > 2100);

  // Fields that differ from the parser's snapshot get an amber ring; the
  // row's reset button rolls title + year back. Not tracked on locked rows.
  const titleEdited = !isLocked && item.title !== item.original.title;
  const yearEdited = !isLocked && item.year !== item.original.year;
  const anyEdited = titleEdited || yearEdited;

  // A matched row's pill shows the match confidence ('high' = exact year,
  // 'medium' = ±1): parser confidence stops mattering once the row has a
  // tmdbId. Pre-preview, failed or without matchConfidence it shows the
  // parser's confidence. No-match rows get a gray "No match" pill instead.
  const displayedConfidence: Confidence =
    preview?.status === 'matched' && preview.matchConfidence
      ? preview.matchConfidence
      : item.confidence;
  const confidenceClass =
    displayedConfidence === 'high'
      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
      : displayedConfidence === 'medium'
        ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
        : 'bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-300';

  // A red border on an invalid value wins over the amber "edited" ring.
  const editedRingClass =
    'ring-2 ring-amber-300 dark:ring-amber-400/50 border-amber-300 dark:border-amber-400/50';
  const titleClass = titleInvalid
    ? 'border-red-400 focus-visible:ring-red-400/50'
    : titleEdited
      ? editedRingClass
      : '';
  const yearClass = yearInvalid
    ? 'border-red-400 focus-visible:ring-red-400/50'
    : yearEdited
      ? editedRingClass
      : '';

  function handleReset() {
    onPatch({
      title: item.original.title,
      year: item.original.year,
    });
  }

  return (
    <tr
      className={`border-b border-gray-100 dark:border-zinc-800/60 ${
        item.selected ? '' : 'opacity-50'
      }`}
    >
      <td className="px-3 py-2 align-middle">
        <input
          type="checkbox"
          checked={item.selected}
          onChange={(e) => onPatch({ selected: e.target.checked })}
          disabled={isLocked}
          className={`block w-4 h-4 accent-indigo-700 dark:accent-amber-400 ${
            isLocked ? 'opacity-50 cursor-not-allowed' : ''
          }`}
        />
      </td>
      <td className="pl-2 pr-[2.6875rem] py-1.5">
        <Input
          value={item.title}
          onChange={(e) => onPatch({ title: e.target.value })}
          disabled={isLocked}
          className={`h-8 text-sm ${titleClass} ${isLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
        />
        {/* Candidates the matcher couldn't tell apart. The user MUST pick one
            before the row counts toward `validSelected`; the pick is sent
            to the import via `selectedAmbiguousTmdbId`. */}
        {preview?.status === 'ambiguous' &&
          preview.candidates &&
          preview.candidates.length > 0 && (
            <Select
              value={item.selectedAmbiguousTmdbId?.toString() ?? ''}
              onValueChange={(v) =>
                onPatch({ selectedAmbiguousTmdbId: parseInt(v, 10) })
              }
            >
              <SelectTrigger
                className={`mt-1 h-7 text-xs ${item.selectedAmbiguousTmdbId == null ? 'border-amber-400 ring-1 ring-amber-300 dark:ring-amber-400/50' : ''}`}
              >
                <SelectValue placeholder="Pick a candidate…" />
              </SelectTrigger>
              <SelectContent>
                {preview.candidates.map((c) => (
                  <SelectItem key={c.tmdbId} value={c.tmdbId.toString()}>
                    {c.title} ({c.year})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
      </td>
      <td className="pl-0 pr-2 py-1.5 -translate-x-[2.1875rem]">
        <Input
          type="number"
          value={item.year ?? ''}
          onChange={(e) => {
            const v = e.target.value;
            if (v === '') return onPatch({ year: null });
            const n = parseInt(v, 10);
            onPatch({ year: Number.isNaN(n) ? null : n });
          }}
          placeholder="-"
          disabled={isLocked}
          className={`h-8 text-sm w-20 ${yearClass} ${isLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
        />
      </td>
      <td className="pl-0 pr-2 py-1.5 -translate-x-[2.1875rem]">
        {isLocked ? (
          // Already-in-library row: the library badge replaces the destination
          // select, since existing rows are never moved. `inline` (a notch
          // larger than `card`): in a greyed-out row the coloured label is the
          // one signal that matters. No ring on it: it would look like a button.
          <LibraryBadge
            state={preview!.alreadyIn === 'wishlist' ? 'in-wishlist' : 'in-nest'}
            variant="inline"
          />
        ) : (
          <Select
            value={item.destination}
            onValueChange={(v) => onPatch({ destination: v as 'nest' | 'wishlist' })}
          >
            <SelectTrigger className="h-8 text-xs w-[7.9375rem]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="nest">Nest</SelectItem>
              <SelectItem value="wishlist">Planned</SelectItem>
            </SelectContent>
          </Select>
        )}
      </td>
      <td className="px-2 py-1.5 -translate-x-[2.1875rem]">
        {/* `item.confidence` is the parser's confidence in title/year, NOT
            match quality, so a no-match row gets a neutral "No match" pill
            instead. Failed / loading rows keep the parser pill. */}
        {preview?.status === 'no-match' ? (
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[0.625rem] font-bold uppercase tracking-wider bg-gray-100 text-gray-600 dark:bg-zinc-800 dark:text-zinc-400"
            title="No match found in the local catalog or on TMDB for this title + year"
          >
            No match
          </span>
        ) : preview?.status === 'ambiguous' ? (
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[0.625rem] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
            title="Multiple possible matches - pick one from the dropdown to import"
          >
            Ambiguous
          </span>
        ) : (
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[0.625rem] font-bold uppercase tracking-wider ${confidenceClass}`}
            title={
              preview?.status === 'matched' && preview.matchConfidence
                ? "Match confidence - 'high' for exact-year hit, 'medium' for ±1 year, 'low' for looser"
                : 'Confidence in the parsed title/year (pre-match)'
            }
          >
            {displayedConfidence}
          </span>
        )}
      </td>
      <td className="px-2 py-1.5 text-xs -translate-x-[2.1875rem]">
        {/* Why the row isn't a clean exact-year match, so the user can decide
            whether to import as-is. */}
        {(() => {
          // One message per state. The Match column already shows the
          // confidence label; this column explains the why.
          if (preview?.status === 'no-match') {
            return (
              <span
                className="text-white"
                title="No movie with this title + year was found in the local catalog or on TMDB."
              >
                Not found in movie catalog
              </span>
            );
          }
          if (preview?.status === 'ambiguous') {
            return (
              <span
                className="text-amber-700 dark:text-amber-400"
                title="Preview returned multiple plausible candidates - pick one from the dropdown in the Title cell."
              >
                Multiple matches - select one
              </span>
            );
          }
          if (preview?.status === 'matched') {
            // TV fallback wins over the year/title-mismatch labels because
            // the title belongs to a different catalog entirely — the
            // mismatch flavour matters less than "this is a TV title".
            if (preview.matchReason === 'tv fallback') {
              return (
                <span
                  className="text-amber-700 dark:text-amber-400"
                  title="TMDB has this title only in the TV catalog (miniseries / show). Folder import is movie-only, so the actual import will not succeed - add the title via Search instead."
                >
                  Matched from TV catalog: {preview.matchedTitle ?? '?'}
                </span>
              );
            }
            if (preview.matchConfidence === 'low') {
              return (
                <span
                  className="text-amber-700 dark:text-amber-400"
                  title="TMDB returned a movie whose canonical title differs from the parsed title. The matched tmdbId will still be used for import - verify the title in the action bar before continuing."
                >
                  Matched: {preview.matchedTitle ?? '?'}{' '}
                  <span className="text-gray-500 dark:text-zinc-500">
                    (title mismatch)
                  </span>
                </span>
              );
            }
            if (preview.matchConfidence === 'medium') {
              return (
                <span
                  className="text-amber-700 dark:text-amber-400"
                  title="Filename year differs from matched movie year - the matched tmdbId will still be used for import."
                >
                  Matched: {preview.matchedYear}{' '}
                  <span className="text-gray-500 dark:text-zinc-500">
                    (year mismatch)
                  </span>
                </span>
              );
            }
            // 'high' or undefined matchConfidence — clean exact match,
            // nothing notable to surface.
          }
          // Pre-preview / failed / clean high-confidence match.
          return <span className="text-gray-400 dark:text-zinc-600">-</span>;
        })()}
      </td>
      <td className="px-3 py-1.5 -translate-x-[2.1875rem]">
        <div className="flex items-center justify-end gap-1.5">
          {/* Reset to detected, only after an edit. Restores title and year;
              selection and destination are user intent, so they stay. */}
          {anyEdited && (
            <button
              type="button"
              onClick={handleReset}
              aria-label="Reset to detected values"
              title="Reset title and year to what we detected"
              className="text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 transition-colors"
            >
              <Undo2 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onRemove}
            aria-label="Remove from import"
            className="text-gray-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </td>
    </tr>
  );
}
