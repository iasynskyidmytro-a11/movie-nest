'use client';

import { useEffect, useRef, useState } from 'react';
import { Film, Tv } from 'lucide-react';
import type { TLibraryStatus } from '@/types/library-status';
import { buildPosterUrl } from '@/lib/tmdb-image';
import { formatPersonDate, personAge } from '@/lib/format-person-dates';
import { wireToStatus } from '@/components/people/people-types';
import type { PersonDetails, CastCredit, CrewCredit } from '@/components/people/people-types';
import { selectKnownFor, BIOGRAPHY_MIN_REM, fitKnownForTiles } from '@/components/people/known-for';

const GENDER_LABELS: Record<number, string> = {
  1: 'Female',
  2: 'Male',
  3: 'Non-binary',
};

export function InformationTab({
  person,
  cast,
  crew,
  onPreview,
}: {
  person: PersonDetails;
  cast: CastCredit[];
  crew: CrewCredit[];
  onPreview: (tmdbId: number, mediaType: string, fallback: TLibraryStatus) => void;
}) {
  // Cheap (filter + sort + slice over a few hundred credits) — computed
  // inline rather than memoized; this file uses no useMemo elsewhere.
  const knownFor = selectKnownFor(person.knownForDepartment, cast, crew);
  const hasBiography = Boolean(person.biography);

  // The age is counted to the viewer's own calendar day - or to the day of
  // death. That day is read once, when the tab opens.
  const [today] = useState(() => new Date());
  const age = personAge(person.birthday, person.deathday, today);

  // Known For poster size, measured (fitKnownForTiles): the room depends on
  // the screen, the biography's font and what sits above the posters, so it
  // is re-measured whenever the tab, its content or the posters change
  // size. Until the first measure the posters are 7rem, three to a row.
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const tilesRef = useRef<HTMLUListElement>(null);
  const [tileGrid, setTileGrid] = useState<{ cols: number; width: number } | null>(null);
  const knownForCount = knownFor.length;
  useEffect(() => {
    const scroll = scrollRef.current;
    const grid = gridRef.current;
    const tiles = tilesRef.current;
    if (!scroll || !grid || !tiles || knownForCount === 0) return;
    const measure = () => {
      // The three-column layout (min-[1650px] below) puts Known For beside
      // the biography; otherwise it fills the column it is in.
      const besideBiography = hasBiography && window.matchMedia('(min-width: 1650px)').matches;
      let columnWidth: number;
      if (besideBiography) {
        const gridStyle = getComputedStyle(grid);
        const gap = parseFloat(gridStyle.columnGap) || 0;
        const first = grid.firstElementChild as HTMLElement | null;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        columnWidth = grid.clientWidth - (first?.offsetWidth ?? 0) - 2 * gap - BIOGRAPHY_MIN_REM * rem;
      } else {
        columnWidth = (tiles.parentElement ?? tiles).clientWidth;
      }
      const next = fitKnownForTiles(scroll, tiles, knownForCount, besideBiography, columnWidth);
      setTileGrid((prev) => (prev && prev.cols === next.cols && prev.width === next.width ? prev : next));
    };
    if (typeof ResizeObserver === 'undefined') {
      measure();
      return;
    }
    // Setting the posters' size changes the Known For column and the
    // biography's line breaks, which measure to the same answer, so this
    // settles after one round.
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    observer.observe(grid);
    observer.observe(tiles);
    return () => observer.disconnect();
  }, [knownForCount, hasBiography]);

  // Three columns on a wide panel: the photo and the facts; the biography;
  // Known For as a block of posters at the right edge, as narrow as its
  // posters, so the biography gets all the width in between. Narrower, Known
  // For moves under the biography (60ch); narrower still, everything stacks,
  // the photo beside the facts.
  //
  // The breakpoints are the viewport's: the panel is what is left of it
  // beside the 20rem list of people. The grid carries the biography's font
  // size, so `ch` in its columns measures that text. The scroll container
  // is `relative` so fitKnownForTiles can measure offsets within it.
  return (
    <div ref={scrollRef} className="relative h-full overflow-y-auto px-6 pt-5 pb-6 [scrollbar-gutter:stable]">
      <div ref={gridRef} className="grid grid-cols-1 gap-x-10 gap-y-6 text-sm [@media(max-height:1080px)]:text-base min-[1200px]:grid-cols-[15rem_minmax(0,60ch)] min-[1650px]:grid-cols-[17.5rem_minmax(0,1fr)_auto]">
        <div className="flex flex-col sm:flex-row min-[1200px]:flex-col gap-5 min-[1200px]:row-span-2 min-[1650px]:row-span-1">
          <div className="w-full max-w-[16rem] sm:w-44 sm:shrink-0 min-[1200px]:w-full min-[1200px]:max-w-none aspect-[2/3] rounded-xl overflow-hidden bg-gray-200 dark:bg-zinc-800">
            {person.profilePath ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={buildPosterUrl(person.profilePath)}
                alt={person.name}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-3xl text-zinc-500">
                {person.name.charAt(0)}
              </div>
            )}
          </div>

          <dl className="flex flex-col gap-3 min-w-0">
            {person.knownForDepartment && (
              <Field label="Known for" value={person.knownForDepartment} />
            )}
            {person.gender != null && GENDER_LABELS[person.gender] && (
              <Field label="Gender" value={GENDER_LABELS[person.gender]} />
            )}
            {person.birthday && (
              <Field label="Born" value={formatPersonDate(person.birthday)} />
            )}
            {person.deathday && (
              <Field label="Died" value={formatPersonDate(person.deathday)} />
            )}
            {age != null && (
              <Field label={person.deathday ? 'Age at death' : 'Age'} value={String(age)} />
            )}
            {person.placeOfBirth && (
              <Field label="Place of birth" value={person.placeOfBirth} />
            )}
            {person.alsoKnownAs.length > 0 && (
              <Field
                label="Also known as"
                value={person.alsoKnownAs.slice(0, 5).join(', ')}
              />
            )}
          </dl>
        </div>

        {person.biography && (
          <section className="min-w-0">
            <h3 className="text-sm [@media(max-height:1080px)]:text-base font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mb-2">
              Biography
            </h3>
            <p className="leading-relaxed text-gray-800 dark:text-zinc-200 whitespace-pre-line">
              {person.biography}
            </p>
          </section>
        )}

        {/* Known For (see selectKnownFor / knownForScore), hidden when the
            role pool has no credits. Without a biography the posters take
            the biography's column. */}
        {knownFor.length > 0 && (
          <section className={`min-w-0 min-[1200px]:col-start-2 ${hasBiography ? 'min-[1650px]:col-start-3 min-[1650px]:row-start-1' : ''}`}>
            <h3 className="text-sm [@media(max-height:1080px)]:text-base font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mb-2">
              Known For
            </h3>
            {/* Posters alone - no title, rating or status of ours over
                them. A click opens the title's details in the DeepDive
                window, like a filmography card; a title without a poster
                shows its name. Sized by fitKnownForTiles. */}
            <ul
              ref={tilesRef}
              className="grid grid-cols-[repeat(3,7rem)] gap-3"
              style={tileGrid ? { gridTemplateColumns: `repeat(${tileGrid.cols}, ${tileGrid.width}px)` } : undefined}
            >
              {knownFor.map((m) => (
                <li key={`${m.mediaType}:${m.tmdbId}`}>
                  <button
                    type="button"
                    aria-label={`Open ${m.title} details`}
                    onClick={() => onPreview(m.tmdbId, m.mediaType, wireToStatus(m.libraryStatus))}
                    className="group block w-full aspect-[2/3] rounded-lg overflow-hidden bg-gray-100 dark:bg-zinc-950 ring-1 ring-gray-200 dark:ring-zinc-800/80 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 dark:focus-visible:ring-amber-400"
                  >
                    {m.posterPath ? (
                      // w185 on a 1x screen (tiles are about 130-190 CSS px),
                      // w342 on denser ones. Density, not `sizes`: the tile
                      // width is measured only after the first render, and a
                      // choice by width made before it could fetch twice.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={buildPosterUrl(m.posterPath, 'w342')}
                        srcSet={`${buildPosterUrl(m.posterPath, 'w185')} 1x, ${buildPosterUrl(m.posterPath, 'w342')} 2x`}
                        alt={m.title}
                        decoding="async"
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.06]"
                      />
                    ) : (
                      <span className="w-full h-full flex flex-col items-center justify-center gap-2 p-2 text-center text-xs text-gray-400 dark:text-zinc-500">
                        {m.mediaType === 'tv' ? <Tv className="w-6 h-6" /> : <Film className="w-6 h-6" />}
                        <span className="line-clamp-3">{m.title}</span>
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs [@media(max-height:1080px)]:text-sm font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400">
        {label}
      </dt>
      <dd className="text-gray-900 dark:text-white">{value}</dd>
    </div>
  );
}
