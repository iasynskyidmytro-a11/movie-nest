"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { MovieFromSearch } from "@/types/movie";
import { AnimatePresence, motion, type MotionStyle } from "framer-motion";
import {
  Star,
  Film,
  Users,
  Trophy,
  Bookmark,
  BookmarkCheck,
  Trash2,
  Heart,
  PackagePlus,
  Play,
  Layers,
  Sparkles,
  ExternalLink,
  Asterisk,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import React, {useEffect, useRef, useState} from "react";
import { Button } from "@/components/ui/button";
import { LibraryBadge } from "@/components/ui/library-badge";
import type { CollectionPayload } from "@/types/collection";
import { useDeepDive } from "@/contexts/deep-dive-context";
import { PosterPickerModal } from "@/components/poster-picker-modal";
import { buildPosterUrl } from "@/lib/tmdb-image";
import { backdropBackground } from "@/lib/backdrop-background";
import { POSTER_COLUMN, POSTER_COLUMN_FIXED, POSTER_SIZES, POSTER_SIZES_FIXED, posterSrcSet } from "@/lib/details-poster";
import { useBackdropFrames, FrameSwitcher, FramesCard, FramesGallery } from "@/components/backdrop-frames";
import { splitPeopleNames } from "@/lib/people-names";
import { stripCollectionSuffix } from "@/lib/franchise-name";
import { isDecade } from "@/lib/decade";
import { FIRST_MOVIE_YEAR } from "@/lib/ranking-rules";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {capitalize} from "@/lib/utils";
import { detectBrowserRegion } from "@/lib/timezone-to-country";
import { runRegionDetectionOnce } from "@/lib/region-detect-once";
import { toast } from "@/hooks/use-toast";

// Watch providers — shape of the slimmed response from
// GET /api/media/[type]/[id]/watch-providers. The route already strips the
// `ads` bucket and returns null when there are no actionable providers in the
// user's region.
type WatchProvider = {
  logo_path:         string;
  provider_id:       number;
  provider_name:     string;
  display_priority?: number;
};
type WatchProvidersResponse = {
  region: string;
  providers: {
    link:      string;
    flatrate?: WatchProvider[];
    rent?:     WatchProvider[];
    buy?:      WatchProvider[];
  } | null;
};

// Module-scoped cache so re-selecting the same row inside one session is
// instant and doesn't refire the lazy fetch. Survives selection changes;
// cleared on full page reload. Keyed by library id (`tmdb-{type}-{tmdbId}`).
// Not keyed by the region: a changed region shows only after a reload -
// acceptable because the region rarely changes.
const watchProvidersCache = new Map<string, WatchProvidersResponse>();

// Module-scoped, like the cache above: TMDb collection id → whether its
// Franchise chip shows (the collection has >= 2 released parts). Filled from
// the /nest and /wishlist list rows, which already carry the count, and from
// successful probes; a failed probe is not stored, so the next open retries.
// Keyed by collection id, so every title of one franchise shares the answer.
const franchiseVisibleCache = new Map<number, boolean>();

const EXTRAS_INTERVAL_MS = 1000;

// Whether the open title may ask for its extras now: watch providers, frames and
// the franchise probe. At most one title per interval may, because with an arrow
// key held every row becomes the open title for a moment. The title that stays
// open always gets its turn, and one opened after an interval of rest gets it
// at once. An answer that is cached already needs no turn.
//
// The requests of a title that is no longer open are aborted. While TMDb does not
// answer, each of them waits for many seconds, and over HTTP/1.1 a browser keeps six
// connections to a site: those of three titles would hold back every other request,
// also a move to Planned.
function useExtrasTurn(id: string | null): boolean {
  const [turnOf, setTurnOf] = useState<string | null>(null);
  const lastTurnAt = useRef(-Infinity);

  useEffect(() => {
    if (id === null) return;
    // `performance.now()`: a change of the system clock must not stretch the wait.
    const wait = Math.max(0, lastTurnAt.current + EXTRAS_INTERVAL_MS - performance.now());
    const timer = setTimeout(() => {
      lastTurnAt.current = performance.now();
      setTurnOf(id);
    }, wait);
    return () => {
      clearTimeout(timer);
      setTurnOf(null);
    };
  }, [id]);

  return id !== null && turnOf === id;
}

// Collection actions under the poster, one row on every screen: Watchlist
// and Move share it, Delete is an icon at its end; the modal preview's Add /
// Move buttons (previewActions) take the same halves. Sizes use flex-basis
// because the actions container forces `width: 100%` on every button, and a
// basis outranks a width where a width utility would lose.
// On screens up to 1080px tall the column is narrower by more than the text
// (globals.css), so "Move to Planned" fits it only with a tighter padding and
// icon gap there.
const ACTION_ROW_HALF = 'flex-1 min-w-0 [@media(max-height:1080px)]:px-2';
const ACTION_ROW_ICON = 'grow-0 shrink-0 basis-10 px-0';
// The first button of the row. In a poster column narrower than usual, where the
// labels no longer fit side by side, it takes a line of its own and the rest share the
// next one: the basis is then far over 100%, and otherwise 0.
const ACTION_ROW_LEAD = 'basis-[max(0px,calc((var(--poster-w)_-_24px_-_100%)*999))] max-w-full';
const ACTION_ICON = 'w-4 h-4 mr-2 [@media(max-height:1080px)]:mr-1.5 shrink-0';

// The chips under the header share one outlined chip, filled with the accent
// only on hover, so they do not compete with the collection actions under
// the poster. The near-white background of the light theme lifts them off
// the backdrop.
const DRILL_DOWN_CHIP =
  'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-bold dark:font-semibold border border-indigo-400 text-indigo-700 bg-white/80 dark:bg-transparent hover:bg-indigo-700 hover:border-indigo-700 hover:text-white dark:border-amber-400/60 dark:text-amber-400 dark:hover:bg-amber-400 dark:hover:border-amber-400 dark:hover:text-black transition-colors max-w-full';

// The title. Its size falls with the width of its own box (`cqi`) and with the
// number of its letters (`--letters`), so that a long title keeps to two lines
// where it can: at most 2rem, at least 1.25rem.
const TITLE_TEXT =
  '[font-family:system-ui,sans-serif] font-bold [font-size:clamp(1.25rem,285cqi/var(--letters),2rem)] leading-[1.22] tracking-[0.04em] text-balance break-words text-gray-900 dark:text-white dark:drop-shadow-[0_2px_6px_rgba(0,0,0,0.6)]';

function formatCurrency(value: number): string {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000)     return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000)         return `$${(value / 1_000).toFixed(0)}K`;
  return `$${value}`;
}

interface MediaDetailsProps {
  item: MovieFromSearch | null;
  // Tells /nest from /wishlist for the EmptyLibraryState placeholder (only
  // when `item` is null) and the Move-to-X button label (only with
  // `showActions`). Embedded previews pass an item and `showActions={false}`,
  // so they reach neither and need not pick a mode.
  mode?: 'nest' | 'wishlist';
  // True when the user's library for this mode has no rows: the no-item
  // placeholder becomes an empty state with entry points instead of the
  // generic "Select…" message.
  isLibraryEmpty?: boolean;
  onDelete?: (id: string) => void;
  onUpdate?: (id: string, changes: Partial<MovieFromSearch>) => void;
  onMove?: (id: string, toWishlist: boolean) => void;
  // False hides the collection-mutation buttons (Add to Watchlist, Move to
  // Planned/Nest, Delete) for read-only previews.
  showActions?: boolean;
  // Strip the outer wrapper chrome (bg/border/rounded/backdrop-blur and the
  // viewport-relative height + own scroll) so the component can be embedded
  // inside another container (e.g., a Dialog) without visible nesting.
  compact?: boolean;
  // Bulk-edit mode in the Dashboard. When true, this pane is "frozen" — it
  // still renders the last selected item but its action buttons (watchlist
  // toggle, move, delete) are disabled to prevent single-row mutations from
  // racing with an in-progress multi-select flow.
  editMode?: boolean;
  // Add-to-library actions for embedded previews (DeepDive movie content),
  // used with `showActions=false`: one row, Planned left, Nest right, after
  // MovieCard's three states:
  //   - not-in-library (state A): Add to Planned + Add to Nest buttons
  //   - in Wishlist  (state B): "Planned" status label + Move to Nest button
  //   - in Nest      (state C): "In Nest" status label only
  // No Watchlist toggle or Delete - those need an owned row (/nest,
  // /wishlist). The parent owns the add (POST/PATCH + optimistic state).
  previewActions?: {
    isInNest:        boolean;
    isInWishlist:    boolean;
    onAddToNest:     () => void;
    onAddToWishlist: () => void;
  };
  // False keeps the page-pane look (the title's backdrop behind the pane,
  // the Frames card and gallery to look through) but drops choosing a
  // background frame or a poster - for panes that show catalog data rather
  // than the user's own row (the /top-movies Top 100). Defaults to true.
  canChangeArt?: boolean;
}

export function MediaDetails({
  item,
  mode = 'nest',
  isLibraryEmpty = false,
  onDelete,
  onUpdate,
  onMove,
  showActions = true,
  compact = false,
  editMode = false,
  previewActions,
  canChangeArt = true,
}: MediaDetailsProps) {
  const router = useRouter();
  const [isInWatchlist, setIsInWatchlist] = useState<boolean>(false);
  const extrasTurn = useExtrasTurn(item?.id ?? null);
  const isValid = (value?: string | null) =>
      Boolean(value) && value !== "N/A";
  const [trailerOpen, setTrailerOpen] = useState(false);
  // The title's frames (components/backdrop-frames.tsx): the Frames card and
  // its gallery everywhere; leafing them behind the pane and saving the
  // background only on /nest and /wishlist - the DeepDive window
  // (`compact`) keeps the title's own backdrop and only looks.
  const frames = useBackdropFrames(
    item?.mediaType === 'movie' || item?.mediaType === 'tv' ? item.mediaType : null,
    typeof item?.tmdbId === 'number' ? item.tmdbId : null,
    item?.backdropPath ?? null,
    item?.backdropPathOverride ?? null,
    item?.backdropHidden ?? false,
  );
  const paneRef = useRef<HTMLDivElement>(null);
  const [framesOpen, setFramesOpen] = useState(false);
  // What is being saved: a frame, or the background off / on.
  const [savingBackground, setSavingBackground] = useState<'frame' | 'hidden' | null>(null);
  // Hiding the details shows the frame whole. The pane goes back to its top
  // first, so the switcher (in the header) stays in view to bring them back;
  // while they are hidden the pane does not scroll.
  const toggleFrameText = () => {
    paneRef.current?.scrollTo({ top: 0 });
    frames.toggleText();
  };
  const [posterPickerOpen, setPosterPickerOpen] = useState(false);
  const [watchProviders, setWatchProviders] = useState<WatchProvidersResponse | null>(null);
  // Franchise chip: renders ONLY for a collection with >= 2 RELEASED parts,
  // so Heat-style collections (1 released + 1 announced) stay hidden.
  //
  // Where the answer comes from, cheapest first:
  //   1. The /nest and /wishlist list row: collectionJson.releasedPartsCount.
  //      Only >= 2 is trusted: 0 also means "not in the cache yet", and a
  //      smaller count goes to the probe, which refreshes a stale collection.
  //   2. `franchiseVisibleCache` for this collection id. The full details that
  //      replace the list row carry no count, so a re-opened title lands here.
  //   3. The probe: GET /api/collections/[id] (DB with a 30-day TTL, TMDb only
  //      when missing or stale; released parts only). DeepDive starts here.
  //
  // Probe status: 200 with >= 2 parts shows the chip; 200 with fewer, or 404,
  // hides it. 400 / 5xx / network hide it silently and are not cached, so a
  // re-open retries - no toast for a passive hint.
  //
  // `franchiseShownFor` holds the collection id the chip was confirmed for,
  // so another title never shows the previous title's answer for a frame.
  const collectionId = item?.collectionJson?.id;
  const listReleasedParts = item?.collectionJson?.releasedPartsCount;
  const listSaysFranchise = typeof listReleasedParts === 'number' && listReleasedParts >= 2;
  const [franchiseShownFor, setFranchiseShownFor] = useState<number | null>(null);
  const deepDive = useDeepDive();

  useEffect(() => {
    if (typeof collectionId !== 'number') return;
    if (listSaysFranchise) {
      franchiseVisibleCache.set(collectionId, true);
      setFranchiseShownFor(collectionId);
      return;
    }
    const known = franchiseVisibleCache.get(collectionId);
    if (known !== undefined) {
      setFranchiseShownFor(known ? collectionId : null);
      return;
    }
    if (!extrasTurn) return;
    const request = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/collections/${collectionId}`, { signal: request.signal });
        if (request.signal.aborted) return;
        if (res.status === 404) {
          franchiseVisibleCache.set(collectionId, false);
          return;
        }
        if (!res.ok) return; // 400 / 5xx — chip stays hidden, retried later
        const data = (await res.json()) as CollectionPayload;
        const visible = Array.isArray(data.parts) && data.parts.length >= 2;
        franchiseVisibleCache.set(collectionId, visible);
        if (request.signal.aborted) return;
        if (visible) setFranchiseShownFor(collectionId);
      } catch {
        // Aborted or a network error — chip stays hidden silently, retried later.
      }
    })();
    return () => { request.abort(); };
  }, [collectionId, listSaysFranchise, extrasTurn]);

  const hasTrailer =
    item?.trailerSite === 'YouTube' && Boolean(item?.trailerKey);
  const trailerEmbedUrl = hasTrailer
    ? `https://www.youtube.com/embed/${item!.trailerKey}?autoplay=1&rel=0`
    : null;

  // TMDb-first field resolution
  const displayPoster = buildPosterUrl(item?.posterPath) ?? item?.poster ?? null;
  const displayPlot   = item?.overview || item?.plot || null;
  const displayYear   = item?.year ?? (item?.releaseDate ? item.releaseDate.substring(0, 4) : null) ?? null;
  const displayType   = item?.mediaType === 'tv' ? 'series' : item?.mediaType === 'movie' ? 'movie' : item?.type ?? null;
  // Decade lookup for the TV "Top 10 of {decade}s" affordance. Snaps the
  // first 4-digit year in displayYear (handles "2015", "2015 - 2020", and
  // "1990 - Ongoing" alike) down to the decade start; a decade without a
  // top is refused by /api/series/top-by-decade with a 400.
  const tvDecade = (() => {
    if (displayType !== 'series' || !displayYear) return null;
    const m = displayYear.match(/(\d{4})/);
    if (!m) return null;
    const y = parseInt(m[1], 10);
    const decade = Math.floor(y / 10) * 10;
    return isDecade(decade) ? decade : null;
  })();

  useEffect(() => {
    setIsInWatchlist(item?.inWatchList ?? false);
  }, [item]);

  // Lazy-load watch providers on selection change, cache first. Failures are
  // swallowed: the section just does not render (supplementary content). Not
  // asked for without the actions: the section stands among them.
  // The first call per browser session also detects the region from the IANA
  // timezone and PATCHes /api/account/region (gated by `sessionStorage`); no
  // geo-IP service, and a VPN does not change it.
  useEffect(() => {
    if (!item?.id || !item?.tmdbId) {
      setWatchProviders(null);
      return;
    }
    if (item.mediaType !== 'movie' && item.mediaType !== 'tv') {
      setWatchProviders(null);
      return;
    }

    const cached = watchProvidersCache.get(item.id);
    if (cached) {
      setWatchProviders(cached);
      return;
    }

    setWatchProviders(null);
    if (!showActions || !extrasTurn) return;
    const request = new AbortController();
    void (async () => {
      try {
        // Region auto-detect, once per browser session. Awaited so the fetch
        // below sees the new region. The flag is set only after a successful
        // PATCH (`lib/region-detect-once.ts`), so a network / server failure
        // leaves the gate open and the next open retries. Not aborted with the
        // title: it saves a setting of the account.
        if (typeof window !== 'undefined') {
          await runRegionDetectionOnce(
            window.sessionStorage,
            detectBrowserRegion,
            async (region) => {
              const res = await fetch('/api/account/region', {
                method:  'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ region }),
              });
              // Read the answer to its end, whatever its status: a browser
              // reports a request whose `no-store` body was never read as
              // still running, so anything waiting for the network to go
              // quiet waits forever. A failed read is a failure like any
              // other: the flag stays unset and the next open retries.
              await res.text();
              // Treat non-2xx as failure too (4xx/5xx) — otherwise the
              // flag would be set on a server error and the user would be
              // stuck on the default region for the rest of the session.
              if (!res.ok) throw new Error(`PATCH /api/account/region returned ${res.status}`);
            },
          );
        }

        const res = await fetch(
          `/api/media/${item.mediaType}/${item.tmdbId}/watch-providers`,
          { signal: request.signal },
        );
        if (!res.ok) return;
        const data = (await res.json()) as WatchProvidersResponse;
        if (request.signal.aborted) return;
        watchProvidersCache.set(item.id, data);
        setWatchProviders(data);
      } catch {
        // Swallow — supplementary content, just don't render the section.
      }
    })();

    return () => { request.abort(); };
  }, [item?.id, item?.tmdbId, item?.mediaType, showActions, extrasTurn]);

  async function toggleWatchlist() {
    if (!item?.id) return;
    const newValue = !isInWatchlist;
    setIsInWatchlist(newValue);
    onUpdate?.(item.id, { inWatchList: newValue });
    try {
      const res = await fetch(`/api/movies/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inWatchList: newValue }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Refresh the route's App Router cache after a SUCCESSFUL persist. The
      // /nest and /wishlist RSC snapshots are not invalidated by a client
      // PATCH, so a later browser Back would restore a stale inWatchList and
      // the Dashboard reseed would drop the row from the "watched" filter
      // (titles outside the Watchlist).
      router.refresh();
    } catch (error) {
      // Roll back and say so: without the toast the optimistic flip silently
      // snaps back and the user re-clicks without knowing why.
      console.error('Failed to toggle watchlist:', error);
      setIsInWatchlist(!newValue);
      onUpdate?.(item.id, { inWatchList: !newValue });
      toast({
        variant: 'destructive',
        title: 'Could not update watchlist',
        description: 'Your watchlist was restored to its previous state. Please try again.',
      });
    }
  }

  function moveToWishlist() {
    if (!item?.id) return;
    onMove?.(item.id, true);
  }

  function moveToNest() {
    if (!item?.id) return;
    onMove?.(item.id, false);
  }

  function handleDelete() {
    if (!item?.id) return;
    onDelete?.(item.id);
  }

  if (!item) {
    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex items-center justify-center h-full bg-indigo-100/80 dark:bg-zinc-900/40 backdrop-blur-sm p-8 rounded-2xl border border-gray-200 dark:border-zinc-800/50"
        >
          {isLibraryEmpty ? (
            <EmptyLibraryState mode={mode} />
          ) : (
            <p className="text-zinc-500 dark:text-zinc-400 text-lg">
              Select a movie or series from the list
            </p>
          )}
        </motion.div>
    );
  }

  // ── What the header and the info cards show ─────────────────────────────
  const isTV = item.mediaType === 'tv';

  // Saves this title's background through PATCH /api/movies/[id]. The
  // answer is the full item, handed up like the poster picker's, so the
  // saved state comes back with the details. False when it failed (a toast
  // says so; nothing changes on screen but what was already shown).
  const patchBackground = async (
    what: 'frame' | 'hidden',
    body: { backdropPathOverride?: string | null; backdropHidden: boolean },
    failure: { title: string; description: string },
  ): Promise<boolean> => {
    setSavingBackground(what);
    try {
      const res = await fetch(`/api/movies/${item.id}`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      onUpdate?.(item.id, (await res.json()) as MovieFromSearch);
      return true;
    } catch {
      toast({ variant: 'destructive', ...failure });
      return false;
    } finally {
      setSavingBackground(null);
    }
  };
  // A frame as the background (UserMedia.backdropPathOverride); the title's
  // own backdrop is saved as null, clearing the choice. Also turns a
  // background that was off back on.
  const saveBackground = (path: string) =>
    patchBackground(
      'frame',
      { backdropPathOverride: path === item.backdropPath ? null : path, backdropHidden: false },
      { title: 'Could not save the background', description: 'The frame is still shown, but not saved. Please try again.' },
    );
  // "No background" in the switcher (UserMedia.backdropHidden): the frame
  // goes once the change is saved, and the preview with it - turning the
  // background back on shows the frame saved before.
  const toggleBackground = async () => {
    const hide = !frames.hidden;
    const saved = await patchBackground(
      'hidden',
      { backdropHidden: hide },
      { title: hide ? 'Could not turn the background off' : 'Could not turn the background on', description: 'Please try again.' },
    );
    if (saved) frames.clearPreview();
  };

  // The title's backdrop as the background of the whole pane, on /nest and
  // /wishlist. In the DeepDive window (`compact`) the window's scroll area
  // carries it instead - see deep-dive-movie-content.tsx. The frame is the
  // title's own backdrop until the user leafs to another (`frames`), and
  // none when the user turned the background off for the title.
  const backdropBg = compact || frames.hidden ? null : backdropBackground(frames.path);
  const showFrames = Boolean(item.backdropPath) && typeof item.tmdbId === 'number' && (item.mediaType === 'movie' || item.mediaType === 'tv');
  // Setting the background: /nest and /wishlist only (not the DeepDive
  // window, not a `canChangeArt={false}` pane).
  const canSetBackground = showFrames && !compact && canChangeArt;
  const heroFacts = [
    isValid(displayYear) ? displayYear! : null,
    isValid(displayType) ? capitalize(displayType!) : null,
    displayType === 'movie' && isValid(item.runtime) ? item.runtime! : null,
    displayType === 'series' && item.numberOfSeasons != null
      ? `${item.numberOfSeasons} ${item.numberOfSeasons === 1 ? 'season' : 'seasons'}`
      : null,
  ].filter((fact): fact is string => fact !== null);
  const heroTagline = isValid(item.tagline) ? item.tagline! : null;
  const heroRating = item.tmdbRating?.toFixed(1) ?? null;
  const heroHasFacts = Boolean(heroRating) || heroFacts.length > 0;
  const frameSwitcher = canSetBackground ? (
    <FrameSwitcher
      frames={frames}
      onToggleText={toggleFrameText}
      onToggleHidden={() => { void toggleBackground(); }}
      onSave={(path) => { void saveBackground(path); }}
      saving={savingBackground}
    />
  ) : null;
  // The whole header, for screens taller than 1080px; on shorter ones the
  // title and tagline alone, and the facts line opens the left column (see
  // the layout below).
  const hero = (
    <TitleHero title={item.title} tagline={heroTagline} rating={heroRating} facts={heroFacts} aside={frameSwitcher} />
  );
  const heroTitle = (
    <TitleHero title={item.title} tagline={heroTagline} rating={heroRating} facts={heroFacts} aside={frameSwitcher} showFacts={false} />
  );

  // The row of chips above the cards: the trailer and IMDb, then the
  // drill-downs - Top 10 of the year, the franchise, similar titles.
  // Top 10 shows only on the pages (not `compact`) and only for a year or
  // decade the rankings cover. Franchise: movies only (TMDb has no TV
  // collections) and only past the >= 2 released parts gate above.
  //
  // More-like-this has NO visibility probe: TMDb returns a non-empty list for
  // effectively every title (even a zero-vote film returns hundreds); the
  // rare empty case is the modal's empty state. Not gated on `compact`, so
  // the deep-dive stack can chain title → similar → title.
  const collection = !isTV && typeof collectionId === 'number' && (listSaysFranchise || franchiseShownFor === collectionId)
    ? item.collectionJson
    : null;
  // TMDb names every franchise "X Collection" - the suffix is stripped at
  // display time only (data untouched), with the helper /franchises uses.
  const franchiseName = collection && typeof collection.name === 'string'
    ? stripCollectionSuffix(collection.name)
    : null;
  const recommendationsId = item.tmdbId;
  const showMovieTop = !compact && displayType === 'movie' && isValid(displayYear) && /^\d{4}$/.test(displayYear!)
    && Number(displayYear) >= FIRST_MOVIE_YEAR.rating;
  const showTvTop    = !compact && displayType === 'series' && isValid(displayYear) && tvDecade !== null;
  const hasImdbLink = typeof item.imdbId === 'string' && /^tt\d+$/.test(item.imdbId);
  const hasLinks = hasTrailer || hasImdbLink || showMovieTop || showTvTop || Boolean(franchiseName) || typeof recommendationsId === 'number';

  const genres = isValid(item.genre)
    ? item.genre!.split(',').map((genre) => genre.trim()).filter(Boolean)
    : [];

  // Cast & crew card. Names and order come from the MediaItem strings
  // (`director` / `writer` / `actors`), which keep TMDb's main cast/crew
  // order. `item.people` ONLY resolves a name to a tmdbPersonId for a link, so
  // guest-actor PersonCredit rows from /people-import never reach Stars.
  const crew = [
    !isTV && isValid(item.director)
      ? { label: 'Director', text: item.director!, lookup: buildPersonLookup(item.people?.directors) }
      : null,
    isTV && isValid(item.director)
      ? { label: 'Creator', text: item.director!, lookup: buildPersonLookup(item.people?.creators) }
      : null,
    isValid(item.writer)
      ? { label: 'Writer', text: item.writer!, lookup: buildPersonLookup(item.people?.writers) }
      : null,
    isValid(item.actors)
      ? { label: 'Stars', text: item.actors!, lookup: buildPersonLookup(item.people?.cast) }
      : null,
  ].filter((row): row is NonNullable<typeof row> => row !== null);

  // Details card: what the header's line of facts leaves out. Laid out like
  // Cast & crew above it - a label column, a row per field - so the labels
  // of both cards line up.
  const details = [
    displayType === 'movie' && item.budget != null
      ? { label: 'Budget', value: formatCurrency(item.budget) }
      : null,
    displayType === 'movie' && item.revenue != null
      ? { label: 'Revenue', value: formatCurrency(item.revenue) }
      : null,
    displayType === 'series' && item.numberOfEpisodes != null
      ? { label: 'Episodes', value: String(item.numberOfEpisodes) }
      : null,
    displayType === 'series' && item.episodeRunTime != null
      ? { label: 'Ep. Runtime', value: `${item.episodeRunTime} min` }
      : null,
    isValid(item.country) ? { label: 'Country', value: item.country! } : null,
    isValid(item.productionCompanies) ? { label: 'Production', value: item.productionCompanies! } : null,
    isValid(item.awards) ? { label: 'Awards', value: item.awards! } : null,
  ].filter((row): row is NonNullable<typeof row> => row !== null);

  const links = hasLinks ? (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {hasTrailer && (
        <DrillDownChip
          icon={<Play className="w-3.5 h-3.5 shrink-0" />}
          label="Trailer"
          title="Watch the trailer"
          ariaLabel="Watch the trailer"
          onClick={() => setTrailerOpen(true)}
        />
      )}
      {hasImdbLink && (
        <DrillDownChip
          icon={<ExternalLink className="w-3.5 h-3.5 shrink-0" />}
          label="IMDb"
          title="Open on IMDb"
          ariaLabel="Open on IMDb (opens in new tab)"
          href={`https://www.imdb.com/title/${item.imdbId}/`}
        />
      )}
      {showMovieTop && (
        <DrillDownChip
          icon={<Trophy className="w-3.5 h-3.5 shrink-0" />}
          label={`Top 10 of ${displayYear}`}
          title={`Top movies from ${displayYear}`}
          ariaLabel={`Show top 10 movies from ${displayYear}`}
          onClick={() => deepDive.push({
            kind: 'topByYear',
            year: displayYear!,
            sort: 'rating',
          })}
        />
      )}
      {showTvTop && (
        <DrillDownChip
          icon={<Trophy className="w-3.5 h-3.5 shrink-0" />}
          label={`Top 10 of ${tvDecade}s`}
          title={`Top series from the ${tvDecade}s`}
          ariaLabel={`Show top 10 series from the ${tvDecade}s`}
          onClick={() => deepDive.push({
            kind:   'topByDecade',
            decade: String(tvDecade),
          })}
        />
      )}
      {collection && franchiseName && (
        <DrillDownChip
          icon={<Layers className="w-3.5 h-3.5 shrink-0" />}
          label="Franchise"
          title={`Franchise: ${franchiseName}`}
          ariaLabel={`Open the ${franchiseName} franchise`}
          onClick={() => { deepDive.push({ kind: 'collection', id: collection.id }); }}
        />
      )}
      {typeof recommendationsId === 'number' && (
        <DrillDownChip
          icon={<Sparkles className="w-3.5 h-3.5 shrink-0" />}
          label="More like this"
          title="Show titles similar to this one"
          ariaLabel="Show titles similar to this one"
          onClick={() => {
            deepDive.push({
              kind:      'recommendations',
              id:        recommendationsId,
              mediaType: isTV ? 'tv' : 'movie',
              title:     item.title ?? '',
            });
          }}
        />
      )}
    </div>
  ) : null;

  return (
      <>
      <motion.div
          ref={paneRef}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className={
            compact
              ? 'pt-[1.375rem] px-[1.125rem] pb-[1.125rem]'
              : `scrollbar-gutter-stable h-full ${frames.textHidden ? 'overflow-hidden' : 'overflow-y-auto'} bg-indigo-100/80 dark:bg-zinc-900/40 backdrop-blur-sm p-[1.125rem] rounded-2xl border border-gray-200 dark:border-zinc-800/50 ${backdropBg?.className ?? ''}`
          }
          // While the details are hidden the frame shows bare: the inline
          // background-image wins over the backdrop classes' scrims. The cast:
          // React's and framer-motion's CSS types declare `pathLength`
          // differently; this style holds only `--backdrop` and a background.
          style={(backdropBg
            ? (frames.textHidden ? { ...backdropBg.style, backgroundImage: 'var(--backdrop)' } : backdropBg.style)
            : undefined) as MotionStyle | undefined}
      >
        {/* Keyed on item.id: the old content fades out fully before the new
            fades in (`mode="wait"`), while the styled box above stays
            mounted. 150ms feels quick but readable; longer drags.
            The marks `data-shot-*` name the parts of the pane for the entrance of
            a Random Pick (opening-shot.tsx). */}
        <AnimatePresence mode="wait">
        <motion.div
            key={item.id}
            data-shot-content={item.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className={frames.textHidden ? 'invisible' : undefined}
        >
        {/* Header: title, tagline and facts line (TitleHero), then the chips.
            On screens taller than 1080px all of it spans both columns, so the
            first card and the poster start on one line. On shorter ones (Full
            HD) only title and tagline span them (mb-6 = TitleHero's gap-2 +
            mt-4); the facts line and chips open the left column, so the
            poster starts level with the facts line and saves height. Both
            variants are in the DOM; one is hidden per viewport. */}
        <div data-shot-header className="mb-4 flex flex-col gap-2 [@media(max-height:1080px)]:hidden">
          {hero}
          {links}
        </div>
        <div data-shot-header className="mb-6 [@media(min-height:1081px)]:hidden">
          {heroTitle}
        </div>

        {/* Text and poster side by side: in the DeepDive window (`compact`)
            from 1024px of window, in a pane always, as it stands in
            AppShell. */}
        <div className={`flex flex-col gap-8 ${compact ? 'lg:flex-row' : 'sm:flex-row'}`}>
          <motion.div
              data-shot-info
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              className="flex-1 min-w-0 flex flex-col gap-4"
          >
            {(heroHasFacts || links) && (
              <div className="flex flex-col gap-2 [@media(min-height:1081px)]:hidden">
                {heroHasFacts && <HeroFacts rating={heroRating} facts={heroFacts} />}
                {links}
              </div>
            )}

            {(genres.length > 0 || isValid(displayPlot)) && (
              <InfoCard title="Overview">
                {genres.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {genres.map((genre) => (
                      <span
                        key={genre}
                        className="px-2.5 py-0.5 rounded-full text-sm font-bold dark:font-normal border border-indigo-200 dark:border-zinc-700 bg-white/70 dark:bg-zinc-900/40 text-gray-700 dark:text-zinc-300"
                      >
                        {genre}
                      </span>
                    ))}
                  </div>
                )}
                {isValid(displayPlot) && (
                  <p className="text-base leading-relaxed font-bold dark:font-normal text-gray-800 dark:text-zinc-200">{displayPlot}</p>
                )}
              </InfoCard>
            )}

            {crew.length > 0 && (
              <InfoCard title="Cast & crew">
                <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-2">
                  {crew.map((row) => (
                    <React.Fragment key={row.label}>
                      <dt className="pt-0.5 text-sm font-bold dark:font-normal text-gray-500 dark:text-zinc-400">{row.label}</dt>
                      <dd className="min-w-0 text-base font-bold dark:font-medium text-gray-800 dark:text-zinc-200">
                        <PeopleNames text={row.text} lookup={row.lookup} />
                      </dd>
                    </React.Fragment>
                  ))}
                </dl>
              </InfoCard>
            )}

            {details.length > 0 && (
              <InfoCard title="Details">
                <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-2">
                  {details.map((row) => (
                    <React.Fragment key={row.label}>
                      <dt className="pt-0.5 text-sm font-bold dark:font-normal text-gray-500 dark:text-zinc-400">{row.label}</dt>
                      <dd className="min-w-0 text-base font-bold dark:font-medium text-gray-800 dark:text-zinc-200">{row.value}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              </InfoCard>
            )}

            {showFrames && <FramesCard frames={frames} onOpen={() => setFramesOpen(true)} twoRows={!compact} canLoad={extrasTurn} />}
          </motion.div>

          {/* The poster column, as wide as lib/details-poster.ts says. On
              Full HD, with the columns side by side, it rises 1rem above the
              facts line, into the gap under the tagline (1.5rem - so 0.5rem
              stays to the frame switcher above it when there is no tagline). */}
          <motion.div
              data-shot-poster
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              className={`flex flex-col gap-4 ${compact
                ? `${POSTER_COLUMN_FIXED} [@media(min-width:1024px)_and_(max-height:1080px)]:-mt-4`
                : `${POSTER_COLUMN} [@media(max-height:1080px)]:-mt-4`} shrink-0`}
          >
            {(() => {
              // The poster opens the picker only on /nest and /wishlist
              // (showActions, not compact); the choice persists per row in
              // UserMedia.posterPathOverride. Modal previews show catalog
              // data, not user-owned rows, and keep it static.
              const canPickPoster = !compact && showActions && canChangeArt && Boolean(displayPoster);
              const PosterRoot: 'div' | 'button' = canPickPoster ? 'button' : 'div';
              return (
                <PosterRoot
                  type={canPickPoster ? 'button' : undefined}
                  onClick={canPickPoster ? () => setPosterPickerOpen(true) : undefined}
                  aria-label={canPickPoster ? `Choose poster for ${item.title}` : undefined}
                  className={`relative w-full aspect-[2/3] group ${canPickPoster ? 'cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 dark:focus-visible:ring-amber-400 rounded-2xl' : ''}`}
                >
                  <div className="absolute inset-0 rounded-2xl overflow-hidden">
                    {displayPoster ? (
                      // Raw <img>, as for the other TMDb posters: next/image
                      // takes one source, so it would send the large file to
                      // every screen. `src` stays the last attribute: React
                      // sets them in order, and Safari starts on `src` at once.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                          alt={`${item.title} poster`}
                          fetchPriority="high"
                          decoding="async"
                          className="absolute inset-0 w-full h-full object-cover text-transparent transition-transform duration-500 group-hover:scale-105 [filter:brightness(1.1)_contrast(1.1)]"
                          sizes={compact ? POSTER_SIZES_FIXED : POSTER_SIZES}
                          srcSet={item.posterPath ? posterSrcSet(item.posterPath) : undefined}
                          src={displayPoster}
                      />
                    ) : (
                      // Old titles can have a NULL posterPath: show a Film-icon
                      // placeholder like TopMovieCard does.
                      <div className="absolute inset-0 flex items-center justify-center bg-gray-100 dark:bg-zinc-900 text-gray-300 dark:text-zinc-700">
                        <Film className="w-16 h-16" />
                      </div>
                    )}
                  </div>
                </PosterRoot>
              );
            })()}

            {showActions && (
              // [&_button]:w-full + [&_a]:w-full make every nested button and
              // link fill the column: shadcn Button is inline-flex and would
              // size to its content, a staircase down the column.
              <div className="flex flex-col gap-2 [&_button]:w-full [&_a]:w-full">

                {/* — Collection actions —
                    Disabled in bulk-edit mode: a click would race the
                    multi-select flow and, via the watchlist toggle's
                    onUpdate, trip the lazy-fetch effect. */}
                <div className="flex flex-row flex-wrap gap-2">
                <Button
                    variant="outline"
                    disabled={editMode}
                    className={`${ACTION_ROW_HALF} ${ACTION_ROW_LEAD} ${isInWatchlist ? 'bg-indigo-700 text-white hover:bg-indigo-800 hover:text-white dark:bg-amber-400 dark:text-black dark:hover:bg-amber-500 dark:hover:text-black' : 'text-indigo-700 border-indigo-300 hover:bg-indigo-50 hover:border-indigo-400 dark:text-amber-400 dark:border-amber-500/50 dark:hover:bg-amber-400/10 dark:hover:border-amber-400'}`}
                    onClick={() => void toggleWatchlist()}
                >
                  {isInWatchlist ? (
                      <BookmarkCheck className={ACTION_ICON} />
                  ) : (
                      <Bookmark className={ACTION_ICON} />
                  )}
                  <span className="truncate">{isInWatchlist ? 'In Watchlist' : 'Add to Watchlist'}</span>
                </Button>
                {mode === 'nest' ? (
                  <Button
                      variant="outline"
                      disabled={editMode}
                      className={`${ACTION_ROW_HALF} font-semibold bg-sky-50 text-sky-700 border-sky-600 hover:bg-sky-100 dark:font-medium dark:bg-background dark:text-sky-400 dark:border-sky-400 dark:hover:bg-sky-400/10`}
                      onClick={moveToWishlist}
                  >
                    <Heart className={ACTION_ICON} />
                    <span className="truncate">Move to Planned</span>
                  </Button>
                ) : (
                  <Button
                      variant="outline"
                      disabled={editMode}
                      className={`${ACTION_ROW_HALF} font-semibold bg-emerald-50 text-emerald-700 border-emerald-600 hover:bg-emerald-100 dark:font-medium dark:bg-background dark:text-emerald-400 dark:border-emerald-400 dark:hover:bg-emerald-400/10`}
                      onClick={moveToNest}
                  >
                    <PackagePlus className={ACTION_ICON} />
                    <span className="truncate">Move to Nest</span>
                  </Button>
                )}

                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="outline" disabled={editMode} aria-label="Delete" title="Delete" className={`${ACTION_ROW_ICON} text-red-500 border-red-300 hover:bg-red-50 hover:text-red-600 hover:border-red-400 dark:text-red-400 dark:border-red-400/50 dark:hover:bg-red-400/10 dark:hover:border-red-400`}>
                      <Trash2 className="w-4 h-4 shrink-0" />
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-800">
                    <AlertDialogHeader>
                      <AlertDialogTitle className="text-gray-900 dark:text-zinc-100">Delete Movie</AlertDialogTitle>
                      <AlertDialogDescription className="text-gray-600 dark:text-zinc-400 text-md">
                        Are you sure you want to delete &quot;<span className="text-indigo-600 dark:text-yellow-300 font-semibold">{item.title}</span>&quot; from your nest?
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel className="bg-gray-100 dark:bg-zinc-800 text-gray-800 dark:text-zinc-100 hover:bg-gray-200 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700">
                        Cancel
                      </AlertDialogCancel>
                      <AlertDialogAction
                          className="bg-red-600 text-white hover:bg-red-700"
                          onClick={handleDelete}
                      >
                        Delete
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
                </div>

                {/* — Watch providers (JustWatch via TMDb) —
                    Hidden when the region has no data (providers === null).
                    The attribution line is required by TMDb's terms of use
                    and JustWatch licensing. */}
                {watchProviders?.providers && (
                  <>
                    <hr className="border-gray-500 dark:border-zinc-700 my-1" />
                    <WatchProvidersBlock data={watchProviders.providers} />
                  </>
                )}

              </div>
            )}

            {/* Planned before Nest in the markup too, so Tab goes the way the eye
                does. */}
            {!showActions && previewActions && (
              <div className="flex flex-row flex-wrap gap-2">
                {/* Hidden once in Nest: the Wishlist relation is dropped then. */}
                {!previewActions.isInNest && (
                  previewActions.isInWishlist ? (
                    <LibraryBadge state="in-wishlist" variant="modal" className={`flex-1 min-w-0 ${ACTION_ROW_LEAD}`} />
                  ) : (
                    <Button
                      variant="outline"
                      onClick={previewActions.onAddToWishlist}
                      className={`${ACTION_ROW_HALF} ${ACTION_ROW_LEAD} font-semibold bg-sky-50 text-sky-700 border-sky-600 hover:bg-sky-100 dark:font-medium dark:bg-background dark:text-sky-400 dark:border-sky-400 dark:hover:bg-sky-400/10`}
                    >
                      <Heart className={ACTION_ICON} />
                      <span className="truncate">Add to Planned</span>
                    </Button>
                  )
                )}

                {previewActions.isInNest ? (
                  <LibraryBadge state="in-nest" variant="modal" className="flex-1 min-w-0" />
                ) : (
                  <Button
                    variant="outline"
                    onClick={previewActions.onAddToNest}
                    className={`${ACTION_ROW_HALF} font-semibold bg-emerald-50 text-emerald-700 border-emerald-600 hover:bg-emerald-100 dark:font-medium dark:bg-background dark:text-emerald-400 dark:border-emerald-400 dark:hover:bg-emerald-400/10`}
                  >
                    {previewActions.isInWishlist
                      ? <PackagePlus className={ACTION_ICON} />
                      : <Bookmark className={ACTION_ICON} />}
                    <span className="truncate">
                      {previewActions.isInWishlist ? 'Move to Nest' : 'Add to Nest'}
                    </span>
                  </Button>
                )}
              </div>
            )}
          </motion.div>
        </div>
        </motion.div>
        </AnimatePresence>
      </motion.div>

      {showFrames && (
        <FramesGallery
          open={framesOpen}
          onOpenChange={setFramesOpen}
          frames={frames}
          title={item.title}
          canSave={canSetBackground}
          onSave={(path) => { void saveBackground(path); }}
          saving={savingBackground !== null}
        />
      )}

      {hasTrailer && (
        <Dialog open={trailerOpen} onOpenChange={setTrailerOpen}>
          <DialogContent
            className="w-[min(85vw,calc(85vh*16/9))] [@media(max-height:1080px)]:w-[min(64vw,calc(64vh*16/9))] max-w-none pt-10 px-0 pb-0 overflow-hidden bg-black border-zinc-800"
            closeClassName="top-3 right-3 [&_svg]:h-5 [&_svg]:w-5"
          >
            <DialogTitle className="sr-only">{item!.title} - Trailer</DialogTitle>
            <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
              <iframe
                src={trailerEmbedUrl!}
                title={`${item!.title} trailer`}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="absolute inset-0 w-full h-full"
              />
            </div>
          </DialogContent>
        </Dialog>
      )}

      {!compact && showActions && item && typeof item.tmdbId === 'number'
        && (item.mediaType === 'movie' || item.mediaType === 'tv') && (
        <PosterPickerModal
          open={posterPickerOpen}
          onOpenChange={setPosterPickerOpen}
          tmdbId={item.tmdbId}
          mediaType={item.mediaType}
          libraryId={item.id}
          currentPosterPath={item.posterPath ?? null}
          originalLanguage={item.originalLanguage}
          onSelected={(updated) => onUpdate?.(item.id, updated)}
        />
      )}

      </>
  );
}

// Build a case-insensitive name → person lookup from a people bucket. Used to
// decorate the `*`-joined name strings on MediaItem with clickable links
// without changing the displayed names or their order.
function buildPersonLookup(
  people: ReadonlyArray<{ tmdbPersonId: number; name: string }> | null | undefined,
): Map<string, { tmdbPersonId: number; name: string }> {
  const out = new Map<string, { tmdbPersonId: number; name: string }>();
  if (!people) return out;
  for (const p of people) {
    const key = p.name.trim().toLowerCase();
    if (key && !out.has(key)) out.set(key, p);
  }
  return out;
}

// Renders a `*`-joined `text` (e.g. "Tom Hanks * Robin Wright", see
// lib/people-names.ts) as a list of name tokens, linking the ones present in
// `lookup` and keeping the rest as plain text. Text and order come from
// `text` alone; PersonCredit only provides the link target.
//
// A linked name carries a soft accent underline at rest, so it reads as a
// link without a hover (a phone has none); a name without a page stays plain.
function PeopleNames({ text, lookup }: {
  text: string;
  lookup: Map<string, { tmdbPersonId: number; name: string }>;
}) {
  const names = splitPeopleNames(text);
  if (names.length === 0) return <>{text}</>;

  return (
    <>
      {names.map((name, i) => {
        const link = lookup.get(name.toLowerCase());
        return (
          <span key={`${name}-${i}`}>
            {link ? (
              <Link
                href={`/people?personId=${link.tmdbPersonId}&tab=info`}
                prefetch={false}
                className="underline underline-offset-4 decoration-[length:1.5px] decoration-indigo-500/50 dark:decoration-amber-400/45 hover:text-indigo-700 hover:decoration-indigo-700 dark:hover:text-amber-400 dark:hover:decoration-amber-400 transition-colors"
              >
                {name}
              </Link>
            ) : (
              <span>{name}</span>
            )}
            {/* The separator is drawn, not typed: the "*" character
                sits near the top of the line in the font, an icon
                can be centred on the lowercase letters. The spaces
                around it stay text, so the list still wraps there. */}
            {i < names.length - 1 ? (
              <span className="text-gray-400 dark:text-zinc-500">
                {' '}
                <Asterisk aria-hidden="true" strokeWidth={2.5} className="inline-block align-middle w-3 h-3" />
                {' '}
              </span>
            ) : null}
          </span>
        );
      })}
    </>
  );
}

// The head of the details pane: title, tagline and one line of facts
// (rating · year · type · runtime or seasons). The title's backdrop is the
// background of the whole pane (lib/backdrop-background.ts), not part of this
// header; the shadow keeps the title readable on a bright frame.
//
// `aside` sits at the right edge, above the poster column: the frame
// switcher (components/backdrop-frames.tsx) on /nest and /wishlist. With the
// columns side by side a long title wraps where a poster column of 420px, or 42%
// of a narrow pane, begins (the pane's width less the column and the 2rem gap),
// not at the switcher - also above a larger poster, which must not cost the
// title a line. Where less than 14rem would be left for the title, the switcher
// goes under it.
function TitleHero({ title, tagline, rating, facts, aside, showFacts = true }: {
  title: string;
  tagline: string | null;
  rating: string | null;
  facts: string[];
  aside?: React.ReactNode;
  // False: the title and tagline only (Full HD - the facts line is placed
  // apart, at the top of the left column).
  showFacts?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="@container flex-1 basis-56 min-w-0 lg:max-w-[calc(100%_-_min(var(--poster-w),42%)_-_2rem)]">
          <h2 className={TITLE_TEXT} style={{ '--letters': title.length } as React.CSSProperties}>
            {title}
          </h2>
        </div>
        {aside}
      </div>
      {/* A long tagline wraps within the width the corner glow (light) or
          scrim (dark) covers, and carries its own halo in the same colour,
          so a line that still reaches past them stays readable on any
          frame. */}
      {tagline && (
        <p className="max-w-[44rem] [text-wrap:balance] text-base italic font-bold dark:font-normal text-gray-700 dark:text-zinc-300 [text-shadow:0_0_2px_rgba(255,255,255,0.9),0_0_12px_rgba(255,255,255,0.85)] dark:[text-shadow:0_0_2px_rgba(0,0,0,0.85),0_1px_10px_rgba(0,0,0,0.85)]">
          &quot;{tagline}&quot;
        </p>
      )}
      {showFacts && <HeroFacts rating={rating} facts={facts} className="mt-4" />}
    </div>
  );
}

function HeroFacts({ rating, facts, className }: {
  rating: string | null;
  facts: string[];
  className?: string;
}) {
  if (!rating && facts.length === 0) return null;
  return (
    <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 text-base font-bold dark:font-medium text-gray-800 dark:text-zinc-100 ${className ?? ""}`}>
      {rating && (
        <span
          title="TMDB rating"
          aria-label={`TMDB rating ${rating}`}
          className="inline-flex items-center gap-1.5 font-bold text-indigo-700 dark:text-yellow-300"
        >
          <Star aria-hidden="true" className="w-4 h-4 fill-current" />
          {rating}
        </span>
      )}
      {facts.map((fact, i) => (
        <React.Fragment key={`${fact}-${i}`}>
          {(rating || i > 0) && <span aria-hidden="true" className="text-gray-400 dark:text-zinc-400">·</span>}
          <span className="tabular-nums">{fact}</span>
        </React.Fragment>
      ))}
    </div>
  );
}

// One group of the info column: Overview, Cast & crew, Details. The card is
// translucent in both themes, so the pane's backdrop shows through it,
// dimmed (a dark tint, a translucent white). Its text carries the tagline's
// halo, so it reads on a busy frame too.
function InfoCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 p-4 rounded-xl bg-white/70 dark:bg-zinc-950/60 border border-white/90 dark:border-zinc-700/30 [text-shadow:0_0_2px_rgba(255,255,255,0.9),0_0_12px_rgba(255,255,255,0.85)] dark:[text-shadow:0_0_2px_rgba(0,0,0,0.85),0_1px_10px_rgba(0,0,0,0.85)]"
    >
      <h3 className="text-sm font-bold dark:font-semibold uppercase tracking-wider text-indigo-700 dark:text-amber-400">
        {title}
      </h3>
      {children}
    </section>
  );
}


// One chip of the row under the header. The franchise chip reads just
// "Franchise"; the franchise's name is in its tooltip. With `href` it is a
// link that opens a new tab (IMDb), otherwise a button.
function DrillDownChip({ icon, label, title, ariaLabel, onClick, href }: {
  icon: React.ReactNode;
  label: string;
  title: string;
  ariaLabel: string;
  onClick?: () => void;
  href?: string;
}) {
  const content = (
    <>
      {icon}
      <span className="truncate">{label}</span>
    </>
  );
  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" title={title} aria-label={ariaLabel} className={DRILL_DOWN_CHIP}>
        {content}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} title={title} aria-label={ariaLabel} className={DRILL_DOWN_CHIP}>
      {content}
    </button>
  );
}

function WatchProvidersBlock({ data }: {
  data: NonNullable<WatchProvidersResponse['providers']>;
}) {
  // No provider chips on purpose: TMDb's /watch/providers returns phantom
  // entries (registered for the region, no live offer for the title). The
  // button hands off to TMDb's watch page, which shows only providers with
  // confirmed offers. The disclaimer stays because even that page can
  // disagree with the provider's catalog at click-through time.
  return (
    <div className="flex flex-col gap-2 pt-1">
      <Button
        asChild
        variant="outline"
        className="[@media(max-height:1080px)]:text-base [@media(max-height:1080px)]:leading-tight text-indigo-700 border-indigo-300 hover:bg-indigo-50 hover:border-indigo-400 dark:text-amber-400 dark:border-amber-500/50 dark:hover:bg-amber-500/10 dark:hover:border-amber-400"
      >
        <a
          href={data.link}
          target="_blank"
          rel="noopener noreferrer"
          title="Open watch options via TMDB"
          aria-label="Open watch options via TMDB (opens in new tab)"
        >
          <ExternalLink className="w-4 h-4 mr-2 shrink-0" />
          <span className="truncate">Watch via TMDB</span>
        </a>
      </Button>
      <p className="text-[0.8125rem] text-gray-600 dark:text-white text-center leading-snug">
        Availability shown on TMDB may not reflect<br />
        current offers in your region.
      </p>
      <p className="text-[0.75rem] text-zinc-700 dark:text-white text-center leading-tight">
        Powered by JustWatch · Source: TMDB
      </p>
    </div>
  );
}

// Shown when the user's Nest or Wishlist has zero items: instead of "Select a
// movie or series from the list" (nothing to select), entry points to the
// ways of filling the library.
function EmptyLibraryState({ mode }: { mode: 'nest' | 'wishlist' }) {
  const where = mode === 'nest' ? 'Nest' : 'Planned list';
  return (
    <div className="w-full max-w-2xl flex flex-col items-center text-center">
      <div className="mb-2 text-5xl">📭</div>
      <h2 className="text-xl font-bold text-gray-900 dark:text-white">
        Your {where} is empty
      </h2>
      <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
        Add titles using one of the paths below - once anything lands here,
        this pane shows the details.
      </p>

      <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-3 w-full">
        <EmptyEntryCard
          href="/discover"
          icon={<Sparkles className="w-5 h-5" />}
          title="Discover"
          subtitle="Search TMDB by title and year, or browse trending."
        />
        <EmptyEntryCard
          href="/top-movies"
          icon={<Trophy className="w-5 h-5" />}
          title="Top"
          subtitle="Pick from rated leaderboards by year, decade, or all-time."
        />
        <EmptyEntryCard
          href="/people"
          icon={<Users className="w-5 h-5" />}
          title="People"
          subtitle="Open a director or actor and add titles from their filmography."
        />
      </div>
    </div>
  );
}

function EmptyEntryCard({
  href,
  icon,
  title,
  subtitle,
  accent = false,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  accent?: boolean;
}) {
  return (
    <Link
      href={href}
      className={`group flex flex-col items-start gap-1.5 p-4 rounded-xl text-left transition-colors border ${
        accent
          ? 'border-indigo-300 dark:border-amber-400/50 bg-indigo-50/70 dark:bg-amber-400/10 hover:bg-indigo-100 dark:hover:bg-amber-400/20'
          : 'border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-800/50 hover:bg-gray-50 dark:hover:bg-zinc-800'
      }`}
    >
      <div
        className={`shrink-0 ${
          accent
            ? 'text-indigo-700 dark:text-amber-400'
            : 'text-gray-600 dark:text-zinc-400 group-hover:text-indigo-700 dark:group-hover:text-amber-400'
        }`}
      >
        {icon}
      </div>
      <div className="text-sm font-bold text-gray-900 dark:text-white">
        {title}
      </div>
      <div className="text-xs text-gray-600 dark:text-zinc-400 leading-snug">
        {subtitle}
      </div>
    </Link>
  );
}