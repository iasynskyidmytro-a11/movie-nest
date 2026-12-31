'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronLeft, ChevronRight, Eye, EyeOff, ImageIcon, ImageOff, Images, Loader2, Pin, RotateCcw } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { buildPosterUrl } from '@/lib/tmdb-image';
import { dropDuplicatePosters } from '@/lib/poster-dedupe';

// A title's frames on the details pane (/nest, /wishlist):
//   - the pane's background is the title's own backdrop or the frame the user
//     saved (UserMedia.backdropPathOverride);
//   - the header switcher previews frames behind the pane: the pin saves one;
//     the reset, another title or a reload drop the preview; the eye hides
//     the pane's content; "no background" sets UserMedia.backdropHidden;
//   - the Frames card shows four frames and opens the gallery, where leafing
//     does NOT change the background - "Set as background" saves the frame.
// The DeepDive window gets the card and the gallery for looking only.
//
// Frames come from GET /api/media/[type]/[id]/backdrops (TMDb's backdrops
// without a language, stored in the DB on the first request). A failed fetch
// says so where the frames would be; the next try fetches again. Saving is
// the caller's (`onSave` - PATCH /api/movies/[id] in MediaDetails).

type FrameEntry = {
  filePath:   string;
  iso639_1:   string | null;
  voteCount?: number | null;
  hash?:      string;
  rgb?:       [number, number, number];
};

export type FrameItem = { path: string; votes: number };

// Per browser session, keyed `${mediaType}-${tmdbId}`.
const framesCache = new Map<string, FrameItem[]>();

// The title's own backdrop first, then its other frames (TMDb's vote order)
// with re-uploads - of each other and of the own backdrop - dropped.
// The saved frame, when TMDb no longer lists it (or it was hidden as a
// re-upload), is kept right after.
function buildFrameList(backdrops: FrameEntry[], own: string | null, saved: string | null): FrameItem[] {
  const kept = dropDuplicatePosters(backdrops, own).map((b) => ({ path: b.filePath, votes: b.voteCount ?? 0 }));
  if (!own) return kept;
  const ownItem = kept.find((f) => f.path === own) ?? { path: own, votes: 0 };
  const list = [ownItem, ...kept.filter((f) => f.path !== own)];
  if (saved && !list.some((f) => f.path === saved)) list.splice(1, 0, { path: saved, votes: 0 });
  return list;
}

// TMDb does not mark which backdrops are film frames and which are
// promotional art. Art gets the votes and tops the vote order, while real
// frames come in batches with a vote or two. So the card shows the frames with
// at most STILL_MAX_VOTES votes, then the least-voted of the rest; the title's
// own backdrop (already behind the pane) joins first only when there are too
// few others. A heuristic: art can slip in. Returns indexes into `list`.
const STILL_MAX_VOTES = 2;
function pickStills(list: FrameItem[], count: number): number[] {
  const others = list.map((f, i) => ({ ...f, i })).slice(1);
  const stills = others.filter((f) => f.votes <= STILL_MAX_VOTES);
  const rest = others.filter((f) => f.votes > STILL_MAX_VOTES).reverse();
  const picks = [...stills, ...rest].slice(0, count).map((f) => f.i);
  if (picks.length < count && list.length > 0) picks.unshift(0);
  return picks;
}

export type BackdropFrames = {
  // The frame behind the pane now: the saved one until the user leafs.
  path:       string | null;
  index:      number;
  // The frame saved as the background: the user's, else the title's own.
  savedPath:  string | null;
  isSaved:    boolean;
  // The user turned the background off for this title: no frame behind
  // the pane (the caller leaves it out), whatever `path` says.
  hidden:     boolean;
  // How many frames, once known.
  count:      number | null;
  status:     'idle' | 'loading' | 'error';
  textHidden: boolean;
  // The frames, once known.
  list:       FrameItem[] | null;
  step:       (delta: 1 | -1) => void;
  // Fetch the frames now (the card under the info cards shows them at once).
  load:       () => void;
  // Show frame `index` behind the pane (not saved).
  select:     (index: number) => void;
  toggleText: () => void;
  // Back to the saved frame behind the pane (the switcher's reset); the
  // details stay as they are.
  showSaved:  () => void;
  // Back to the saved frame, details shown (after the background is turned
  // off or on).
  clearPreview: () => void;
};

// `index` null: the saved frame.
type View = { key: string | null; index: number | null; textHidden: boolean };

export function useBackdropFrames(
  mediaType: 'movie' | 'tv' | null,
  tmdbId: number | null,
  ownBackdrop: string | null,
  savedBackdrop: string | null,
  hidden: boolean,
): BackdropFrames {
  const key = mediaType && tmdbId && ownBackdrop ? `${mediaType}-${tmdbId}` : null;
  const [view, setView] = useState<View>({ key, index: null, textHidden: false });
  const [loaded, setLoaded] = useState<{ key: string; frames: FrameItem[] } | null>(null);
  const [status, setStatus] = useState<{ key: string | null; value: BackdropFrames['status'] }>({ key, value: 'idle' });

  // The preview belongs to one visit of a title. The pane stays mounted
  // across titles, so on a title change the preview is dropped here (a state
  // update during render, React's way to reset state on a prop change):
  // coming back shows the saved frame, not the last one leafed to. Only the
  // pin or "Set as background" keeps a frame.
  if (view.key !== key) {
    setView({ key, index: null, textHidden: false });
    // A fetch that failed, or that ends with the visit (below), is forgotten too,
    // so the next open tries again.
    if (status.value !== 'idle') setStatus({ key, value: 'idle' });
  }
  const current: View = view.key === key ? view : { key, index: null, textHidden: false };
  const frames = key ? (loaded?.key === key ? loaded.frames : framesCache.get(key) ?? null) : null;
  const saved = savedBackdrop ?? ownBackdrop;
  const savedIndex = frames && saved ? Math.max(0, frames.findIndex((f) => f.path === saved)) : 0;
  const index = frames && frames.length > 0 ? Math.min(current.index ?? savedIndex, frames.length - 1) : 0;
  const path = frames && frames.length > 0 ? frames[index].path : saved;

  // Ends the requests of a title that is no longer open; why, stands at
  // `useExtrasTurn` in media-details.tsx.
  const visit = useRef<AbortController | null>(null);
  useEffect(() => () => {
    visit.current?.abort();
    visit.current = null;
  }, [key]);

  // Null when the fetch failed (the status says so) or the title was left.
  const ensureLoaded = useCallback(async (): Promise<FrameItem[] | null> => {
    if (!key || !mediaType || !tmdbId) return null;
    const cached = framesCache.get(key);
    if (cached) return cached;
    setStatus({ key, value: 'loading' });
    const { signal } = (visit.current ??= new AbortController());
    try {
      const res = await fetch(`/api/media/${mediaType}/${tmdbId}/backdrops`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { backdrops?: FrameEntry[] };
      // The status is by now that of the title open after it.
      if (signal.aborted) return null;
      const list = buildFrameList(Array.isArray(data.backdrops) ? data.backdrops : [], ownBackdrop, savedBackdrop);
      framesCache.set(key, list);
      setLoaded({ key, frames: list });
      setStatus({ key, value: 'idle' });
      return list;
    } catch {
      if (!signal.aborted) setStatus({ key, value: 'error' });
      return null;
    }
  }, [key, mediaType, tmdbId, ownBackdrop, savedBackdrop]);

  const leaf = useCallback(async (delta: 1 | -1) => {
    const list = await ensureLoaded();
    if (!list) return;
    const n = list.length;
    if (n < 2) return;
    const from = saved ? Math.max(0, list.findIndex((f) => f.path === saved)) : 0;
    setView((v) => {
      const base = v.key === key ? v : { key, index: null, textHidden: false };
      return { ...base, index: ((base.index ?? from) + delta + n) % n };
    });
  }, [key, ensureLoaded, saved]);

  const step = useCallback((delta: 1 | -1) => { void leaf(delta); }, [leaf]);

  const load = useCallback(() => { void ensureLoaded(); }, [ensureLoaded]);

  const select = useCallback((i: number) => {
    setView((v) => {
      const base = v.key === key ? v : { key, index: null, textHidden: false };
      return { ...base, index: i };
    });
  }, [key]);

  const toggleText = useCallback(() => {
    setView((v) => {
      const base = v.key === key ? v : { key, index: null, textHidden: false };
      return { ...base, textHidden: !base.textHidden };
    });
  }, [key]);

  const showSaved = useCallback(() => {
    setView((v) => {
      const base = v.key === key ? v : { key, index: null, textHidden: false };
      return { ...base, index: null };
    });
  }, [key]);

  // Only while still on the same title: the save that calls it can finish
  // after the user moved on.
  const clearPreview = useCallback(() => {
    setView((v) => (v.key === key ? { key, index: null, textHidden: false } : v));
  }, [key]);

  // Load the neighbours ahead, so a leaf shows the next frame at once.
  useEffect(() => {
    if (!frames || frames.length < 2) return;
    preload(frames, index);
  }, [frames, index]);

  return {
    path,
    index,
    savedPath:  saved,
    isSaved:    path === saved,
    hidden,
    count:      frames ? Math.max(frames.length, 1) : null,
    status:     key && status.key === key ? status.value : 'idle',
    textHidden: current.textHidden,
    list:       frames,
    step,
    load,
    select,
    toggleText,
    showSaved,
    clearPreview,
  };
}

function preload(list: FrameItem[], index: number) {
  for (const i of [index + 1, index - 1]) {
    const url = buildPosterUrl(list[(i + list.length) % list.length].path, 'w1280');
    if (url) new Image().src = url;
  }
}

// The switcher in the details pane header: "no background", previous,
// "n / N", next, the eye. `visible` keeps it on screen while the eye hides
// the rest of the pane (`invisible` on the content around it).
//
// "No background" (`onToggleHidden`) turns the frame off for the title and
// back on to the frame saved before; while off, the button stays pressed and
// the rest is dimmed. While the shown frame is not the saved one, the pin
// saves it (`onSave`) and the reset goes back to the saved frame, saving
// nothing. Both keep their place when hidden (`invisible`) and the counter
// has a fixed width, so the block never shifts as they come and go.
export function FrameSwitcher({ frames, onToggleText, onToggleHidden, onSave, saving }: {
  frames:         BackdropFrames;
  onToggleText:   () => void;
  onToggleHidden: () => void;
  onSave:         (path: string) => void;
  // What is being saved: a frame (the pin) or the background off / on.
  saving:         'frame' | 'hidden' | null;
}) {
  const button =
    'inline-flex items-center justify-center w-7 h-7 rounded-full text-gray-600 dark:text-zinc-200 hover:bg-indigo-100 dark:hover:bg-zinc-700/70 disabled:opacity-40 disabled:hover:bg-transparent transition-colors';
  const busy = frames.status === 'loading';
  const single = frames.count === 1;
  const off = frames.hidden;
  const showPin = !off && !frames.isSaved && Boolean(frames.path);
  const showReset = showPin;
  return (
    <div
      role="group"
      aria-label="Frames of the title"
      className="visible shrink-0 inline-flex items-center gap-0.5 p-0.5 rounded-full bg-white/80 dark:bg-zinc-900/70 border border-indigo-200 dark:border-zinc-700 backdrop-blur-sm text-sm"
    >
      <button
        type="button"
        className={`${button} ${off ? 'text-indigo-700! dark:text-amber-400! bg-indigo-100 dark:bg-zinc-700/70' : ''}`}
        disabled={saving !== null}
        onClick={onToggleHidden}
        aria-pressed={off}
        aria-label={off ? 'Background off - show the frame behind the details again' : 'Turn the background off for this title'}
        title={off ? 'Background off - turn it back on' : 'No background'}
      >
        {saving === 'hidden' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageOff className="w-4 h-4" />}
      </button>
      <span aria-hidden className="w-px h-4 mx-0.5 bg-indigo-200 dark:bg-zinc-700" />
      <button type="button" className={button} disabled={busy || single || off} onClick={() => frames.step(-1)} aria-label="Previous frame" title="Previous frame">
        <ChevronLeft className="w-4 h-4" />
      </button>
      <span className={`w-[5.5rem] inline-flex items-center justify-center tabular-nums font-semibold text-gray-700 dark:text-zinc-200 ${off ? 'opacity-40' : ''}`} aria-live="polite">
        {busy ? (
          <Loader2 className="w-4 h-4 animate-spin" aria-label="Loading frames" />
        ) : frames.status === 'error' ? (
          <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400" title="Could not load the frames - try again">
            <AlertCircle className="w-4 h-4" /> Retry
          </span>
        ) : frames.count != null ? (
          `${frames.index + 1} / ${frames.count}`
        ) : (
          'Frames'
        )}
      </span>
      <button type="button" className={button} disabled={busy || single || off} onClick={() => frames.step(1)} aria-label="Next frame" title="Next frame">
        <ChevronRight className="w-4 h-4" />
      </button>
      <button
        type="button"
        className={button}
        disabled={off}
        onClick={onToggleText}
        aria-pressed={frames.textHidden}
        aria-label={frames.textHidden ? 'Show the details again' : 'Hide the details to see the frame'}
        title={frames.textHidden ? 'Show the details again' : 'Hide the details to see the frame'}
      >
        {frames.textHidden ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
      <button
        type="button"
        className={`${button} text-indigo-700! dark:text-amber-400! ${showPin ? '' : 'invisible'}`}
        disabled={saving !== null || !showPin}
        aria-hidden={!showPin}
        tabIndex={showPin ? undefined : -1}
        onClick={() => { if (frames.path) onSave(frames.path); }}
        aria-label="Set this frame as the background"
        title="Set as background"
      >
        {saving === 'frame' && showPin ? <Loader2 className="w-4 h-4 animate-spin" /> : <Pin className="w-4 h-4" />}
      </button>
      <button
        type="button"
        className={`${button} ${showReset ? '' : 'invisible'}`}
        disabled={saving !== null || !showReset}
        aria-hidden={!showReset}
        tabIndex={showReset ? undefined : -1}
        onClick={frames.showSaved}
        aria-label="Back to the saved background frame"
        title="Back to the saved frame"
      >
        <RotateCcw className="w-4 h-4" />
      </button>
    </div>
  );
}

// A second row of four frames, in a window with room for it. From 1780px of
// width the text column keeps its 40rem. From 1530px of height a pane with both
// rows scrolls only under a description of more than 760 characters, or of 300
// where every card is full as well (a dozen actors, seven companies, a tagline of
// two lines): measured with titles of 2 to 104 characters, also in the Top 100,
// whose panes are lower than those of /nest. Measure again after changing what
// stands above the row or beside it. Elsewhere the row is not displayed, and its
// pictures (`loading="lazy"`) are not fetched.
const SECOND_ROW = 'hidden [@media(min-width:1780px)_and_(min-height:1530px)]:block';

// The Frames card under the info cards: four frames side by side (see
// pickStills), with `twoRows` eight where there is room and the title has
// them. The whole card is one button that opens the gallery. Its frame
// mirrors InfoCard in media-details.tsx. It fetches the frames as soon as it
// shows, or once `canLoad` allows it, so the first open of a title fetches them.
export function FramesCard({ frames, onOpen, twoRows = false, canLoad = true }: {
  frames:   BackdropFrames;
  onOpen:   () => void;
  twoRows?: boolean;
  canLoad?: boolean;
}) {
  const { list, status, load } = frames;

  useEffect(() => {
    if (canLoad && !list && status === 'idle') load();
  }, [canLoad, list, status, load]);

  // No frames at all - no card. (The pane offers it only for a title with
  // its own backdrop, which is always in the list, so this is a guard.)
  if (list && list.length === 0) return null;

  // Eight others besides the title's own backdrop, or the first row alone.
  const picks = list ? pickStills(list, twoRows && list.length > 8 ? 8 : 4) : [];
  const cell = (n: number) => `${n < 4 ? 'block' : SECOND_ROW} aspect-video rounded-md`;
  const failed = status === 'error' && !list;

  return (
    <button
      type="button"
      onClick={failed ? load : onOpen}
      disabled={!list && !failed}
      aria-label={failed ? 'Could not load the frames - try again' : `Open the frames${list ? ` (${list.length})` : ''}`}
      className="group w-full text-left flex flex-col gap-3 p-4 rounded-xl bg-white/70 dark:bg-zinc-950/60 border border-white/90 dark:border-zinc-700/30 [text-shadow:0_0_2px_rgba(255,255,255,0.9),0_0_12px_rgba(255,255,255,0.85)] dark:[text-shadow:0_0_2px_rgba(0,0,0,0.85),0_1px_10px_rgba(0,0,0,0.85)] enabled:hover:border-indigo-300 dark:enabled:hover:border-amber-400/50 transition-colors"
    >
      <span className="flex items-center justify-between gap-3">
        <span className="text-sm font-bold dark:font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400">
          Frames
        </span>
        {list && (
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-500 dark:text-zinc-400 group-hover:text-indigo-700 dark:group-hover:text-amber-400 transition-colors">
            <Images className="w-4 h-4" /> {list.length}
          </span>
        )}
      </span>
      {failed ? (
        <span className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
          <AlertCircle className="w-4 h-4" /> Could not load the frames - click to try again.
        </span>
      ) : (
        <span className="grid grid-cols-4 gap-2">
          {list
            ? picks.map((i, n) => (
                <span key={list[i].path} className={`${cell(n)} overflow-hidden bg-gray-200 dark:bg-zinc-800`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={buildPosterUrl(list[i].path, 'w300')} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                </span>
              ))
            : Array.from({ length: twoRows ? 8 : 4 }).map((_, n) => (
                <span key={n} className={`${cell(n)} bg-gray-200 dark:bg-zinc-800 animate-pulse`} />
              ))}
        </span>
      )}
    </button>
  );
}

// The wheel over the gallery's frame leafs at most once per this many ms.
const WHEEL_STEP_MS = 160;

// The gallery, in a window like the trailer's: the frame large, arrows and
// the ← → keys, the strip of all frames below (the wheel scrolls the strip
// sideways; over the frame it leafs). It opens on the frame behind the pane,
// and leafing never changes the background. With `canSave` (/nest, /wishlist)
// "Set as background" saves the frame shown and turns a background that was
// off back on; without it (the DeepDive window) it is for looking only.
export function FramesGallery({ open, onOpenChange, frames, title, canSave = false, onSave, saving = false }: {
  open:         boolean;
  onOpenChange: (open: boolean) => void;
  frames:       BackdropFrames;
  title:        string;
  canSave?:     boolean;
  onSave?:      (path: string) => void;
  saving?:      boolean;
}) {
  const { list, index: backgroundIndex, select, hidden } = frames;
  // "Background" is the saved frame - unless the user turned the background
  // off, when no frame is: then "Set as background" turns it back on with
  // the frame shown, whichever it is.
  const savedIndex = list && !hidden ? list.findIndex((f) => f.path === frames.savedPath) : -1;
  const [shown, setShown] = useState(0);
  // A callback ref: the dialog mounts its content a render after `open`,
  // so the effects below must run again when the strip appears.
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) setShown(backgroundIndex);
  }, [open, backgroundIndex]);

  const n = list?.length ?? 0;
  const at = n > 0 ? Math.min(shown, n - 1) : 0;
  const go = useCallback((delta: 1 | -1) => {
    if (n > 1) setShown((s) => (s + delta + n) % n);
  }, [n]);

  useEffect(() => {
    if (open && list && list.length > 1) preload(list, at);
  }, [open, list, at]);

  // Keep the shown frame in view in the strip (only the strip scrolls).
  useEffect(() => {
    const tile = strip?.children[at] as HTMLElement | undefined;
    if (!strip || !tile) return;
    strip.scrollTo({ left: tile.offsetLeft - (strip.clientWidth - tile.clientWidth) / 2, behavior: 'smooth' });
  }, [at, strip]);

  // The mouse wheel over the strip scrolls it sideways. A native listener,
  // not React's onWheel: that one is passive, so it could not stop the page
  // from scrolling too. Left alone when the strip has nothing to scroll.
  useEffect(() => {
    if (!strip) return;
    const onWheel = (e: WheelEvent) => {
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta === 0 || strip.scrollWidth <= strip.clientWidth) return;
      e.preventDefault();
      strip.scrollLeft += delta;
    };
    strip.addEventListener('wheel', onWheel, { passive: false });
    return () => strip.removeEventListener('wheel', onWheel);
  }, [strip]);

  // The mouse wheel over the frame itself leafs: one frame per notch, at
  // most one every WHEEL_STEP_MS, so a trackpad's stream of small events
  // does not race through the frames. The strip follows (effect above).
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!stage) return;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta === 0) return;
      e.preventDefault();
      const now = Date.now();
      if (now - last < WHEEL_STEP_MS) return;
      last = now;
      go(delta > 0 ? 1 : -1);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [stage, go]);


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[min(90vw,calc((92vh-15rem)*16/9))] max-w-none p-0 gap-0 overflow-hidden bg-white dark:bg-black border-gray-200 dark:border-zinc-800 text-gray-800 dark:text-zinc-200"
        closeClassName="top-3 right-3 [&_svg]:h-5 [&_svg]:w-5"
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
          if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
        }}
      >
        <DialogTitle className="sr-only">{title} - Frames</DialogTitle>
        <div className="flex items-center gap-3 h-12 pl-4 pr-14">
          <span className="text-sm tabular-nums text-gray-500 dark:text-zinc-400">{n > 0 ? `${at + 1} / ${n}` : ''}</span>
          {canSave && onSave && (
            <button
              type="button"
              onClick={() => { if (!list) return; select(at); onSave(list[at].path); }}
              disabled={!list || at === savedIndex || saving}
              className="ml-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-bold dark:font-semibold border border-indigo-400 text-indigo-700 enabled:hover:bg-indigo-700 enabled:hover:border-indigo-700 enabled:hover:text-white dark:border-amber-400/60 dark:text-amber-400 dark:enabled:hover:bg-amber-400 dark:enabled:hover:border-amber-400 dark:enabled:hover:text-black disabled:border-gray-300 disabled:text-gray-400 dark:disabled:border-zinc-700 dark:disabled:text-zinc-400 transition-colors"
            >
              {at === savedIndex ? <Check className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
              {at === savedIndex ? 'Background' : 'Set as background'}
            </button>
          )}
        </div>

        <div ref={setStage} className="relative w-full aspect-video bg-gray-100 dark:bg-black">
          {list ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={list[at].path}
              src={buildPosterUrl(list[at].path, 'w1280')}
              alt={`${title} - frame ${at + 1} of ${n}`}
              className="absolute inset-0 w-full h-full object-contain"
            />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-gray-400 dark:text-zinc-500" />
            </span>
          )}
          {n > 1 && (
            <>
              <button type="button" onClick={() => go(-1)} aria-label="Previous frame" className="absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center bg-white/85 border border-gray-300 text-gray-800 hover:bg-white dark:bg-black/60 dark:border-zinc-700 dark:text-white dark:hover:bg-black/80 transition-colors">
                <ChevronLeft className="w-6 h-6" />
              </button>
              <button type="button" onClick={() => go(1)} aria-label="Next frame" className="absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center bg-white/85 border border-gray-300 text-gray-800 hover:bg-white dark:bg-black/60 dark:border-zinc-700 dark:text-white dark:hover:bg-black/80 transition-colors">
                <ChevronRight className="w-6 h-6" />
              </button>
            </>
          )}
        </div>

        {list && n > 1 && (
          <div ref={setStrip} className="flex gap-2 overflow-x-auto px-3 py-3 [scrollbar-width:thin]">
            {list.map((f, i) => (
              <button
                key={f.path}
                type="button"
                onClick={() => setShown(i)}
                aria-label={`Frame ${i + 1} of ${n}`}
                aria-current={i === at}
                className={`w-48 shrink-0 aspect-video rounded-md overflow-hidden transition-opacity ${
                  i === at ? 'ring-2 ring-indigo-600 dark:ring-amber-400 opacity-100' : 'opacity-60 dark:opacity-50 hover:opacity-90'
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={buildPosterUrl(f.path, 'w300')} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
