'use client';

import { useState } from 'react';
import { performLibraryAction } from '@/lib/library-actions';
import { buildLibraryId } from '@/lib/library-id';
import { MovieCard } from '@/components/movie-card';
import type { MovieFromSearch } from '@/types/movie';
import { useMediaStatus, useMediaStatusStore } from '@/contexts/media-status-context';
import type { TLibraryStatus } from '@/types/library-status';
import { wireToStatus } from '@/components/people/people-types';
import type { FilmoItem } from '@/components/people/people-types';

export function FilmoCard({
  item,
  onPreview,
}: {
  item: FilmoItem;
  onPreview: (tmdbId: number, mediaType: string, fallback: TLibraryStatus) => void;
}) {
  // Narrow the credit's `string` mediaType to the store's discriminator.
  // Filmography credits are always movie or tv; a non-tv value defaults to
  // 'movie' so the hook is called unconditionally (rules of hooks).
  const mediaType: 'movie' | 'tv' = item.mediaType === 'tv' ? 'tv' : 'movie';

  // Effective status: the store's value for this composite key if a client
  // mutation set it this session, else the server-DTO fallback.
  // `useMediaStatus` subscribes per card, so only THIS card re-renders when
  // ITS title's status changes - a prolific actor's filmography can be
  // hundreds of cards.
  const fallbackStatus = wireToStatus(item.libraryStatus);
  const status = useMediaStatus(mediaType, item.tmdbId, fallbackStatus) ?? fallbackStatus;

  const mediaStatusStore = useMediaStatusStore();

  // Split roles into two visual groups: character names (cast) and jobs (crew).
  // Same person may have multiple of each (e.g., dual role + producer + writer).
  const characters = Array.from(
    new Set(
      item.roles
        .map((r) => r.character)
        .filter((c): c is string => typeof c === 'string' && c.length > 0)
    )
  );
  const jobs = Array.from(
    new Set(
      item.roles
        .map((r) => r.job)
        .filter((j): j is string => typeof j === 'string' && j.length > 0)
    )
  );

  // `busy` suppresses a second click while the request is in flight (the
  // card shows its own check-mark flash). The optimistic flip and rollback
  // are published to MediaStatusStore, so the badge updates here AND on
  // every other surface showing this title.
  const [busy, setBusy] = useState<'nest' | 'wishlist' | null>(null);

  // Both adds go through `performLibraryAction` (lib/library-actions.tsx):
  // optimistic publish to the store before the request, rollback publish on
  // failure. This is a PUBLISHER (a user action), never a listener, so it
  // cannot start a store update loop.
  async function addToLibrary(toWishlist: boolean) {
    if (busy) return;
    if (item.mediaType !== 'movie' && item.mediaType !== 'tv') return;

    const previous = status; // effective TLibraryStatus at click-time
    const optimistic: TLibraryStatus = { inNest: !toWishlist, inWishlist: toWishlist };
    setBusy(toWishlist ? 'wishlist' : 'nest');
    mediaStatusStore.setStatus({ tmdbId: item.tmdbId, mediaType, status: optimistic });

    const wasInLibrary = previous.inNest || previous.inWishlist;
    const { ok } = await performLibraryAction({
      tmdbId:       item.tmdbId,
      mediaType,
      title:        item.title,
      toWishlist,
      wasInLibrary,
      onUndone: () => mediaStatusStore.setStatus({ tmdbId: item.tmdbId, mediaType, status: previous }),
    });
    if (!ok) mediaStatusStore.setStatus({ tmdbId: item.tmdbId, mediaType, status: previous });
    setBusy(null);
  }

  async function addToNest()     { await addToLibrary(false); }
  async function addToWishlist() { await addToLibrary(true);  }

  // Preview is backed by /api/media/{mediaType}/{tmdbId} (works for any
  // title). Every card opens the read-only DeepDive modal; library
  // mutations happen via the Nest / Planned buttons of the hover overlay.
  function openDetails() {
    // Pass the effective status as the DeepDive fallback; the push
    // handler resolves it against the store (so it stays correct even
    // if mutated elsewhere this session).
    onPreview(item.tmdbId, item.mediaType, status);
  }

  // The card is the shared poster card of /discover (grid view) in its
  // dense variant. It takes a MovieFromSearch; the credit carries the few
  // fields that card reads.
  const movie: MovieFromSearch = {
    id:          buildLibraryId(item.tmdbId, mediaType),
    tmdbId:      item.tmdbId,
    mediaType,
    title:       item.title,
    posterPath:  item.posterPath,
    releaseDate: item.releaseDate,
    tmdbRating:  item.voteAverage,
    inWatchList: status.inNest || status.inWishlist,
    inWishList:  status.inWishlist,
  };

  // What the person did in the title - the one fact a poster cannot show.
  const caption = [
    characters.length > 0 ? `as ${characters.join(', ')}` : null,
    jobs.length > 0 ? jobs.join(', ') : null,
  ].filter(Boolean).join(' · ');

  return (
    <li>
      <MovieCard
        view="grid"
        compact
        movie={movie}
        isAdded={status.inNest || status.inWishlist}
        isInWishlist={status.inWishlist}
        onAddToNest={() => { void addToNest(); }}
        onAddToWishlist={() => { void addToWishlist(); }}
        onViewDetails={openDetails}
        caption={caption || undefined}
        hideType
      />
    </li>
  );
}
