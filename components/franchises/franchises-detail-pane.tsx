'use client';

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Bookmark, Heart, Loader2, PackagePlus, Star } from "lucide-react";
import { buildPosterUrl } from "@/lib/tmdb";
import { performLibraryAction, UNDO_TOAST_MS, undoToastAction } from "@/lib/library-actions";
import { IN_NEST_TINT_SOFT, IN_WISHLIST_TINT_SOFT } from "@/lib/library-tint";
import { Button } from "@/components/ui/button";
import { LibraryBadge } from "@/components/ui/library-badge";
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
import { FranchisePosterPickerModal } from "@/components/franchises/franchise-poster-picker-modal";
import { useDeepDive } from "@/contexts/deep-dive-context";
import { useMediaStatusOverlay, useMediaStatusStore } from "@/contexts/media-status-context";
import { toast } from "@/hooks/use-toast";
import type { TLibraryStatus } from "@/types/library-status";
import { stripCollectionSuffix, type FranchiseSidebarRow } from "@/lib/franchises-service";
import { RELEASE_DATE_RE, formatReleaseDate, releaseCountdown } from "@/lib/release-date-labels";

// The right pane of /franchises: a wide frame of the franchise on top (name,
// facts, progress ring, the poster over its lower edge), then the films on a
// timeline. Films not out yet come last ("Coming") and can go to Planned
// ahead of time. "Add N missing to Planned" / "... to Nest" adds every
// released film in neither list, after a confirmation, with one "Undo" for
// the batch. A franchise of more than COMPACT_FROM films gets lower rows.

// Mirrors the GET /api/collections/[id] payload. Each part's
// `libraryStatus` is the status until the MediaStatusStore has a newer one.
type PartLibraryStatus = {
  mediaItemId: string | null;
  userMediaId: string | null;
  inLibrary:   boolean;
  inWatchList: boolean;
  inWishList:  boolean;
};

type CollectionPart = {
  tmdbId:        number;
  title:         string;
  releaseDate:   string | null;
  posterPath:    string | null;
  voteAverage:   number | null;
  libraryStatus: PartLibraryStatus;
};

type CollectionPayload = {
  id:           number;
  name:         string;
  overview:     string | null;
  posterPath:   string | null;
  backdropPath: string | null;
  parts:        CollectionPart[];
  // Not released yet; absent from an older server - read as none.
  upcomingParts?: CollectionPart[];
};

// A part as the pane shows it: its effective status (store value, else the
// server's) and whether it is out yet.
type PartView = CollectionPart & {
  mediaType: 'movie';
  upcoming:  boolean;
  status:    TLibraryStatus;
};

interface FranchisesDetailPaneProps {
  row: FranchiseSidebarRow | null;
  // Called when the franchise turns out to be gone from TMDb (the route
  // answers 404): the page takes it off its list. See the fetch below.
  onGone?: (collectionId: number) => void;
}

// More films than this - the compact timeline (lower rows).
const COMPACT_FROM = 10;
// Where "Add N missing to ..." puts the films.
type BulkTarget = 'planned' | 'nest';
// How many "Add N missing to Planned" requests run at once.
const BULK_CONCURRENCY = 3;

// The pane's surface: the same translucent card as the list beside it
// (lib/list-styles.ts → LIST_PANE).
const PANE_SURFACE =
  'h-full bg-white/70 dark:bg-zinc-950/60 backdrop-blur-sm rounded-xl border border-white/90 dark:border-zinc-700/30';

// Text on the frame: a soft halo in the theme's background colour, so it
// reads over any picture.
const ON_FRAME_TEXT =
  '[text-shadow:0_0_6px_rgba(255,255,255,0.9)] dark:[text-shadow:0_1px_3px_rgba(0,0,0,0.8)]';

// The release date and the time left: lib/release-date-labels.ts, shared
// with the DeepDive franchise window.
const yearOf = (p: { releaseDate: string | null }) =>
  p.releaseDate && RELEASE_DATE_RE.test(p.releaseDate) ? p.releaseDate.slice(0, 4) : 'TBA';

function toView(p: CollectionPart, upcoming: boolean): PartView {
  return {
    ...p,
    mediaType: 'movie',
    upcoming,
    // `inLibrary` is the authoritative "in Nest" flag (the route sets it to
    // has && !inWishList); `inWatchList` is the legacy column.
    status: { inNest: p.libraryStatus.inLibrary, inWishlist: p.libraryStatus.inWishList },
  };
}

// Store overlay: a new object only when the status really changed (the
// rule of useMediaStatusOverlay - same reference otherwise).
function withStatus(v: PartView, s: TLibraryStatus): PartView {
  return v.status.inNest === s.inNest && v.status.inWishlist === s.inWishlist ? v : { ...v, status: s };
}

export function FranchisesDetailPane({ row, onGone }: FranchisesDetailPaneProps) {
  const router = useRouter();
  const store = useMediaStatusStore();
  const { push: pushDeepDive } = useDeepDive();
  const [data, setData] = useState<CollectionPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState<BulkTarget | null>(null);
  // The running "Add N missing to ..." - one at a time; its progress shows
  // on its own franchise only.
  const [bulk, setBulk] = useState<{ id: number; target: BulkTarget; done: number; total: number } | null>(null);

  // The latest `onGone`, read by the fetch below without being one of its
  // dependencies - a new callback must not re-fetch the franchise.
  const onGoneRef = useRef(onGone);
  useEffect(() => { onGoneRef.current = onGone; }, [onGone]);

  // Per-part status comes from the MediaStatusStore (one overlay
  // subscription for the pane), so a film added anywhere shows its new
  // status at once. After an add, router.refresh updates the list on the
  // left (its "owned" count is aggregated on the server); it does not
  // re-fetch `data` - the fetch keys on the franchise id.

  // Poster picker, opened by a click on the poster. The PATCH response
  // feeds `data.posterPath`, so the poster swaps without a re-fetch.
  const [posterPickerOpen, setPosterPickerOpen] = useState(false);

  // The fetch is keyed on the franchise id, not on the `row` object: the
  // row is re-created when the list refreshes, and that must not re-fetch.
  const selectedCollectionId = row?.collectionId ?? null;

  useEffect(() => {
    setOverviewOpen(false);
    if (selectedCollectionId == null) {
      setData(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const id = selectedCollectionId;
    setError(null);
    fetch(`/api/collections/${id}`)
      .then(async (res) => {
        // 404: TMDb no longer has this franchise. The route has just marked
        // it deleted (MovieCollection.tmdbDeletedAt), so the server's next
        // list leaves it out, but the list on screen predates that, so the
        // page is told to drop it now - even if the user has moved on: it
        // is a fact about the franchise, not this view. Other failures
        // (5xx, network) may pass, so they keep the message and the row.
        if (res.status === 404) {
          onGoneRef.current?.(id);
          if (!cancelled) setData(null);
          return null;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<CollectionPayload>;
      })
      .then((payload) => {
        if (cancelled || payload === null) return;
        setData(payload);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setData(null);
      });
    return () => { cancelled = true; };
  }, [selectedCollectionId]);

  // Only the open franchise's data: while the next one loads, the last
  // one's frame and films must not show under the new name.
  const current = data && data.id === selectedCollectionId ? data : null;

  const baseViews = useMemo<PartView[]>(
    () => (current
      ? [
          ...current.parts.map((p) => toView(p, false)),
          ...(current.upcomingParts ?? []).map((p) => toView(p, true)),
        ]
      : []),
    [current],
  );
  const views = useMediaStatusOverlay(baseViews, withStatus);

  if (row == null) {
    return (
      <div className={`${PANE_SURFACE} flex flex-col items-center justify-center p-5 text-gray-500 dark:text-zinc-400`}>
        <p className="text-sm">Select a franchise on the left</p>
      </div>
    );
  }

  const released = views.filter((v) => !v.upcoming);
  const coming = views.filter((v) => v.upcoming);
  const inNest = released.filter((v) => v.status.inNest).length;
  const planned = released.filter((v) => v.status.inWishlist).length;
  const missing = released.filter((v) => !v.status.inNest && !v.status.inWishlist);
  // Before the films arrive, the ring shows the list's own count.
  const ringDone = current ? inNest : row.ownedNestCount;
  const ringTotal = current ? released.length : row.totalParts;
  const compact = views.length > COMPACT_FROM;

  const posterPath = current?.posterPath ?? row.posterPath;
  const posterUrl = posterPath ? buildPosterUrl(posterPath, 'w342') : undefined;
  const backdropUrl = current?.backdropPath ? buildPosterUrl(current.backdropPath, 'w1280') : undefined;
  const name = stripCollectionSuffix(row.name);

  const openInDeepDive = (v: PartView) => {
    pushDeepDive({ kind: 'movie', id: v.tmdbId, mediaType: 'movie', initialStatus: v.status });
  };

  // One film to Nest or Planned: optimistic store publish, then the
  // request; the publish is rolled back if it fails (the helper shows the
  // error). "Undo" in the success toast puts the status back.
  async function addPart(v: PartView, toWishlist: boolean) {
    const previous = store.getStatus('movie', v.tmdbId) ?? v.status;
    store.setStatus({ tmdbId: v.tmdbId, mediaType: 'movie', status: { inNest: !toWishlist, inWishlist: toWishlist } });
    const { ok } = await performLibraryAction({
      tmdbId:       v.tmdbId,
      mediaType:    'movie',
      title:        v.title,
      toWishlist,
      wasInLibrary: previous.inNest || previous.inWishlist,
      onUndone: () => {
        store.setStatus({ tmdbId: v.tmdbId, mediaType: 'movie', status: previous });
        router.refresh();
      },
    });
    if (!ok) {
      store.setStatus({ tmdbId: v.tmdbId, mediaType: 'movie', status: previous });
      return;
    }
    router.refresh();
  }

  // "Add N missing to ...", after the confirmation: every released film in
  // neither list, a few requests at a time, each published to the store as
  // it starts and rolled back if it fails. One toast at the end (`silent`
  // per film), with one "Undo" that reverses every add the server confirmed.
  // Only one toast shows at a time (TOAST_LIMIT), so failures go in the same
  // toast; failed films stay missing, so the button offers them again.
  async function addMissing(target: BulkTarget) {
    const toWishlist = target === 'planned';
    const listName = toWishlist ? 'Planned' : 'Nest';
    const targets = missing.slice();
    if (targets.length === 0 || bulk) return;
    const id = row!.collectionId;
    setBulk({ id, target, done: 0, total: targets.length });
    const added: Array<{ v: PartView; previous: TLibraryStatus; undo?: () => Promise<boolean> }> = [];
    const failed: string[] = [];
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < targets.length) {
        const v = targets[next++];
        const previous = store.getStatus('movie', v.tmdbId) ?? v.status;
        if (previous.inNest || previous.inWishlist) {
          // Added elsewhere while this ran - nothing to do.
        } else {
          store.setStatus({ tmdbId: v.tmdbId, mediaType: 'movie', status: { inNest: !toWishlist, inWishlist: toWishlist } });
          const { ok, undo } = await performLibraryAction({
            tmdbId: v.tmdbId, mediaType: 'movie', title: v.title,
            toWishlist, wasInLibrary: false, silent: true,
          });
          if (ok) {
            added.push({ v, previous, undo });
          } else {
            store.setStatus({ tmdbId: v.tmdbId, mediaType: 'movie', status: previous });
            failed.push(v.title);
          }
        }
        setBulk({ id, target, done: ++done, total: targets.length });
      }
    };
    await Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, targets.length) }, worker));
    setBulk(null);

    const undoable = added.filter((a) => a.undo);
    let undoStarted = false;
    const undoBatch = async () => {
      if (undoStarted) return;
      undoStarted = true;
      let reverted = 0;
      let i = 0;
      const undoWorker = async () => {
        while (i < undoable.length) {
          const a = undoable[i++];
          if (await a.undo!()) {
            store.setStatus({ tmdbId: a.v.tmdbId, mediaType: 'movie', status: a.previous });
            reverted++;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, undoable.length) }, undoWorker));
      router.refresh();
      const notReverted = undoable.length - reverted;
      if (notReverted > 0) {
        toast({
          variant:     'destructive',
          title:       "Couldn't undo",
          description: `${notReverted} of ${undoable.length} film${undoable.length === 1 ? '' : 's'} may still be in your ${toWishlist ? 'Planned list' : 'nest'}.`,
        });
      } else {
        toast({ title: `Removed ${reverted} film${reverted === 1 ? '' : 's'} from ${listName}`, description: name });
      }
    };

    const failedNote = failed.length > 0
      ? `${failed.length} could not be added (${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}) - the button offers them again.`
      : '';
    if (added.length > 0) {
      toast({
        title:       `Added ${added.length} film${added.length === 1 ? '' : 's'} to ${listName}`,
        description: failedNote ? `${name}. ${failedNote}` : name,
        ...(undoable.length > 0 && {
          duration: UNDO_TOAST_MS,
          action:   undoToastAction(() => { void undoBatch(); }),
        }),
      });
    } else if (failed.length > 0) {
      toast({
        variant:     'destructive',
        title:       `${failed.length} film${failed.length === 1 ? '' : 's'} could not be added`,
        description: `${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''} - try again, the button adds what is still missing.`,
      });
    }
    router.refresh();
  }

  const firstYear = released.length ? yearOf(released[0]) : null;
  const lastYear = released.length ? yearOf(released[released.length - 1]) : null;

  return (
    <div className={`${PANE_SURFACE} relative overflow-y-auto scrollbar-gutter-stable`}>
      {/* The frame: the backdrop fading into the pane (a plain tint without
          one). 17.5rem high with the focus at 15%: the picture is 16:9 and
          the pane wide, so only a band shows, and faces are usually near
          the top - a shorter frame or a lower focus cuts the heads off. */}
      <div className="relative h-[17.5rem] shrink-0">
        {backdropUrl ? (
          // Raw <img> on purpose, like the other TMDB images in the app.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={backdropUrl}
            alt=""
            className="absolute inset-0 w-full h-full object-cover object-[center_15%] rounded-t-xl"
            style={{
              maskImage: 'linear-gradient(to bottom, black 35%, transparent 100%)',
              WebkitMaskImage: 'linear-gradient(to bottom, black 35%, transparent 100%)',
            }}
          />
        ) : (
          <div className="absolute inset-0 rounded-t-xl bg-gradient-to-b from-indigo-200/70 to-transparent dark:from-zinc-800/70" />
        )}

        <button
          type="button"
          onClick={() => { if (current) setPosterPickerOpen(true); }}
          disabled={!current}
          aria-label="Choose a different poster for this franchise"
          title="Choose a poster"
          className="absolute left-6 -bottom-10 z-10 w-[8.75rem] h-[13.125rem] rounded-xl overflow-hidden bg-gray-200 dark:bg-zinc-900 shadow-[0_12px_30px_rgba(0,0,0,0.45)] ring-2 ring-transparent enabled:hover:ring-indigo-400 dark:enabled:hover:ring-amber-400 transition-all"
        >
          {posterUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={posterUrl} alt="" className="w-full h-full object-cover" />
          ) : null}
        </button>

        <div className="absolute left-[11.625rem] right-6 bottom-3.5 flex items-end justify-between gap-4">
          <div className="min-w-0">
            <h2 className={`text-3xl font-extrabold italic leading-tight text-gray-900 dark:text-white break-words ${ON_FRAME_TEXT}`}>
              {name}
            </h2>
            <p className={`mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-gray-600 dark:text-zinc-300 ${ON_FRAME_TEXT}`}>
              {row.weightedRating != null && (
                <span className="inline-flex items-center gap-1 font-bold text-indigo-700 dark:text-yellow-300">
                  <Star className="w-4 h-4 fill-current" aria-hidden />
                  {row.weightedRating.toFixed(1)}
                </span>
              )}
              <span>{current ? released.length : row.totalParts} films</span>
              {firstYear && lastYear && (
                <span>{firstYear === lastYear ? firstYear : `${firstYear}–${lastYear}`}</span>
              )}
              {coming.length > 0 && (
                <span className="font-semibold text-indigo-700 dark:text-amber-400">
                  {coming.length} coming{coming[0].releaseDate && RELEASE_DATE_RE.test(coming[0].releaseDate) ? ` - next ${formatReleaseDate(coming[0].releaseDate)}` : ''}
                </span>
              )}
            </p>
          </div>
          {ringTotal > 0 && (
            <div className="shrink-0 flex items-center gap-2.5 px-3 py-2 rounded-xl bg-white/70 dark:bg-zinc-950/60 border border-white/90 dark:border-zinc-700/30 backdrop-blur-sm">
              <ProgressRing value={ringDone / ringTotal} />
              <div className="leading-tight">
                <p className="text-xs text-gray-500 dark:text-zinc-400">In your Nest</p>
                <p className="font-bold text-gray-900 dark:text-white tabular-nums">{ringDone} of {ringTotal}</p>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="px-6 pb-6">
        {/* Overview beside the poster's lower part: two lines, "More" for
            the rest. */}
        <div className="ml-[10.375rem] min-h-[2.75rem] pt-2.5">
          {current?.overview ? (
            <p className={`text-sm text-gray-600 dark:text-zinc-400 ${overviewOpen ? '' : 'line-clamp-2'}`}>
              {current.overview}
            </p>
          ) : null}
          {current?.overview && current.overview.length > 160 && (
            <button
              type="button"
              onClick={() => setOverviewOpen((o) => !o)}
              className="mt-0.5 text-xs font-semibold text-indigo-700 dark:text-amber-400 hover:underline"
            >
              {overviewOpen ? 'Less' : 'More'}
            </button>
          )}
        </div>

        {error && (
          <div className="mt-4 flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
            <AlertCircle className="w-4 h-4" />
            Failed to load: {error}
          </div>
        )}

        {!current && !error && (
          <div className="mt-6 flex items-center gap-2 text-sm text-gray-500 dark:text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading the films…
          </div>
        )}

        {current && views.length > 0 && (
          <>
            {/* What the dots mean, with counts, and the batch add. */}
            <div className="mt-3 mb-1 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5"><StatusDot kind="nest" small />In Nest {inNest}</span>
                <span className="inline-flex items-center gap-1.5"><StatusDot kind="planned" small />Planned {planned}</span>
                <span className="inline-flex items-center gap-1.5"><StatusDot kind="missing" small />Missing {missing.length}</span>
                {coming.length > 0 && (
                  <span className="inline-flex items-center gap-1.5"><StatusDot kind="coming" small />Coming {coming.length}</span>
                )}
              </div>
              {(missing.length > 0 || bulk?.id === row.collectionId) && (
                <div className="flex flex-wrap items-center gap-2">
                  {(['planned', 'nest'] as const).map((t) => {
                    const running = bulk !== null && bulk.id === row.collectionId && bulk.target === t;
                    return (
                      <Button
                        key={t}
                        variant="outline"
                        disabled={bulk !== null}
                        title={bulk && bulk.id !== row.collectionId ? 'Films of another franchise are being added' : undefined}
                        onClick={() => setBulkConfirm(t)}
                        className={`h-8 px-3 text-xs font-semibold rounded-lg ${t === 'planned'
                          ? 'text-sky-600 border-sky-500 hover:bg-sky-50 dark:text-sky-400 dark:border-sky-400 dark:hover:bg-sky-400/10'
                          : 'text-emerald-600 border-emerald-500 hover:bg-emerald-50 dark:text-emerald-400 dark:border-emerald-400 dark:hover:bg-emerald-400/10'}`}
                      >
                        {running ? (
                          <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Adding {bulk.done} of {bulk.total}…</>
                        ) : t === 'planned' ? (
                          <><Heart className="w-3.5 h-3.5 mr-1.5" />Add {missing.length} missing to Planned</>
                        ) : (
                          <><Bookmark className="w-3.5 h-3.5 mr-1.5" />Add {missing.length} missing to Nest</>
                        )}
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* The timeline: a line at the left, the year and a status dot
                on it for every film. */}
            <div className="relative mt-2 pl-[7rem] before:absolute before:left-[5.625rem] before:top-2.5 before:bottom-2.5 before:w-0.5 before:bg-slate-400 dark:before:bg-zinc-600">
              {views.map((v, i) => (
                <div key={v.tmdbId}>
                  {i > 0 && (
                    // Between two films: a thin rule across the film column;
                    // the timeline's line at the left stays unbroken.
                    <div className={`h-px bg-gray-200 dark:bg-zinc-700/50 ${compact ? 'my-0.5' : 'my-1'}`} aria-hidden />
                  )}
                  <TimelineItem
                    view={v}
                    compact={compact}
                    onOpen={() => openInDeepDive(v)}
                    onAdd={(toWishlist) => { void addPart(v, toWishlist); }}
                  />
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {current && (
        <FranchisePosterPickerModal
          open={posterPickerOpen}
          onOpenChange={setPosterPickerOpen}
          collectionId={current.id}
          currentPosterPath={current.posterPath}
          onSelected={(nextPosterPath) => {
            setData((d) => (d ? { ...d, posterPath: nextPosterPath } : d));
          }}
        />
      )}

      <AlertDialog open={bulkConfirm !== null} onOpenChange={(o) => { if (!o) setBulkConfirm(null); }}>
        <AlertDialogContent className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-indigo-700 dark:text-amber-400">
              Add {missing.length} film{missing.length === 1 ? '' : 's'} to {bulkConfirm === 'nest' ? 'Nest' : 'Planned'}?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-gray-600 dark:text-zinc-400">
              {missing.slice(0, 8).map((v) => v.title).join(', ')}
              {missing.length > 8 ? ` and ${missing.length - 8} more` : ''} - every released film of {name} that is
              in neither your Nest nor your Planned list.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 hover:bg-gray-200 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { if (bulkConfirm) void addMissing(bulkConfirm); }}
              className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-500"
            >
              Add to {bulkConfirm === 'nest' ? 'Nest' : 'Planned'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ProgressRing({ value }: { value: number }) {
  const c = 2 * Math.PI * 19;
  const v = Math.max(0, Math.min(1, value));
  return (
    <svg viewBox="0 0 46 46" className="w-[2.875rem] h-[2.875rem] shrink-0" aria-hidden>
      <circle cx="23" cy="23" r="19" fill="none" strokeWidth="5" className="stroke-gray-200 dark:stroke-zinc-700" />
      <circle
        cx="23" cy="23" r="19" fill="none" strokeWidth="5" strokeLinecap="round"
        strokeDasharray={`${(c * v).toFixed(1)} ${c.toFixed(1)}`}
        transform="rotate(-90 23 23)"
        className="stroke-indigo-600 dark:stroke-amber-400"
      />
      <text x="23" y="27.5" textAnchor="middle" fontSize="12" fontWeight="800" className="fill-gray-900 dark:fill-white">
        {Math.round(v * 100)}%
      </text>
    </svg>
  );
}

// The dot on the line (and in the legend): filled - in Nest, a ring -
// Planned, empty - in neither, dashed - not out yet.
function StatusDot({ kind, small = false }: { kind: 'nest' | 'planned' | 'missing' | 'coming'; small?: boolean }) {
  const size = small ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5';
  const look = kind === 'nest'
    ? 'bg-emerald-600 border-emerald-600 dark:bg-emerald-400 dark:border-emerald-400'
    : kind === 'planned'
      ? 'bg-white dark:bg-zinc-950 border-sky-600 dark:border-sky-400'
      : kind === 'coming'
        ? 'bg-white dark:bg-zinc-950 border-dashed border-indigo-600 dark:border-amber-400'
        : 'bg-white dark:bg-zinc-950 border-slate-400 dark:border-zinc-600';
  return <span className={`inline-block shrink-0 rounded-full border-2 ${size} ${look}`} aria-hidden />;
}

function TimelineItem({
  view: v,
  compact,
  onOpen,
  onAdd,
}: {
  view: PartView;
  compact: boolean;
  onOpen: () => void;
  onAdd: (toWishlist: boolean) => void;
}) {
  const kind = v.status.inNest ? 'nest' : v.status.inWishlist ? 'planned' : v.upcoming ? 'coming' : 'missing';
  const tint = v.status.inNest ? IN_NEST_TINT_SOFT : v.status.inWishlist ? IN_WISHLIST_TINT_SOFT : '';
  const thumb = v.posterPath ? buildPosterUrl(v.posterPath, 'w92') : undefined;
  const smallButton = 'h-7 px-2.5 text-xs font-semibold rounded-lg';

  return (
    <div className={`relative grid items-center gap-3 rounded-[10px] px-2.5 ${compact ? 'grid-cols-[1.875rem_minmax(0,1fr)_auto] py-[0.1875rem]' : 'grid-cols-[2.5rem_minmax(0,1fr)_auto] py-[0.3125rem]'} ${tint}`}>
      <span className={`absolute -left-[7rem] w-[4.5rem] text-right font-extrabold tabular-nums text-gray-900 dark:text-white ${compact ? 'text-[0.8125rem]' : 'text-sm'}`}>
        {yearOf(v)}
        {v.upcoming && (
          <small className="block text-[0.6875rem] font-semibold text-indigo-700 dark:text-amber-400">{releaseCountdown(v.releaseDate)}</small>
        )}
      </span>
      <span className="absolute -left-[1.8125rem] flex">
        <StatusDot kind={kind} />
      </span>

      <button
        type="button"
        onClick={onOpen}
        aria-label={`View details for ${v.title}`}
        className={`block rounded-[5px] overflow-hidden bg-gray-200 dark:bg-zinc-800 ${compact ? 'w-[1.875rem] h-[2.8125rem]' : 'w-10 h-[3.75rem]'} ${v.upcoming ? 'opacity-60' : ''}`}
      >
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumb} alt="" className="w-full h-full object-cover" />
        ) : null}
      </button>

      <div className={`min-w-0 ${compact ? 'flex items-baseline gap-2.5' : ''}`}>
        <button
          type="button"
          onClick={onOpen}
          className="block min-w-0 max-w-full truncate text-left font-bold text-gray-900 dark:text-white hover:underline"
        >
          {v.title}
        </button>
        <span className={`text-[0.8125rem] ${compact ? 'whitespace-nowrap' : 'block'} ${v.upcoming ? 'text-gray-500 dark:text-zinc-400' : 'font-bold text-indigo-700 dark:text-yellow-300'}`}>
          {v.upcoming
            ? formatReleaseDate(v.releaseDate)
            : v.voteAverage != null ? `★ ${v.voteAverage.toFixed(1)}` : '-'}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        {v.status.inNest ? (
          <LibraryBadge state="in-nest" variant="inline" />
        ) : v.status.inWishlist ? (
          <>
            <LibraryBadge state="in-wishlist" variant="inline" />
            {!v.upcoming && (
              <Button
                variant="outline"
                onClick={() => onAdd(false)}
                className={`${smallButton} text-emerald-600 border-emerald-500 hover:bg-emerald-50 dark:text-emerald-400 dark:border-emerald-400 dark:hover:bg-emerald-400/10`}
                title="Move to Nest"
              >
                <PackagePlus className="w-3.5 h-3.5 mr-1" />Nest
              </Button>
            )}
          </>
        ) : (
          <>
            <Button
              variant="outline"
              onClick={() => onAdd(true)}
              className={`${smallButton} text-sky-600 border-sky-500 hover:bg-sky-50 dark:text-sky-400 dark:border-sky-400 dark:hover:bg-sky-400/10`}
              title="Add to Planned"
            >
              <Heart className="w-3.5 h-3.5 mr-1" />Planned
            </Button>
            {!v.upcoming && (
              <Button
                variant="outline"
                onClick={() => onAdd(false)}
                className={`${smallButton} text-emerald-600 border-emerald-500 hover:bg-emerald-50 dark:text-emerald-400 dark:border-emerald-400 dark:hover:bg-emerald-400/10`}
                title="Add to Nest"
              >
                <Bookmark className="w-3.5 h-3.5 mr-1" />Nest
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
