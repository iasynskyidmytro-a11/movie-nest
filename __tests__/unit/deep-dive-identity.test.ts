import { describe, it, expect } from 'vitest';
import {
  applyMovieStatusToStack,
  mediaStatusToCollectionPartFields,
} from '@/contexts/deep-dive-context';
import { statusToWireFields } from '@/lib/media-status-overlay';
import type { TDeepDiveEntry } from '@/types/deep-dive';
import type { TLibraryStatus } from '@/types/library-status';
import type { CollectionPayload } from '@/types/collection';
import type {
  TopMovieItem,
  TopByYearResponse,
} from '@/components/top-movies/top-movie-card';
import { IN_NEST, IN_PLANNED, NOT_IN_LIBRARY, collectionPart, topMovieItem } from '../helpers/media-fixtures';

// Composite media identity invariant: a media item is identified by
// (mediaType, tmdbId) — never by tmdbId alone. TMDb keeps separate
// id sequences for movies and tv shows; numerically the same id can
// name two unrelated entities, so any cross-stack status mutation
// MUST scope by both fields.
//
// These tests cover `applyMovieStatusToStack`, the pure function that
// DeepDiveProvider runs on every status event of the store.

// The wire fields of a collection part or a ranking item for a status.
const WIRE_NEST    = { inLibrary: true,  inWatchList: true, inWishList: false };
const WIRE_PLANNED = { inLibrary: false, inWatchList: true, inWishList: true  };

function makeMovieEntry(
  id: number,
  mediaType: 'movie' | 'tv',
  initialStatus?: TLibraryStatus,
): TDeepDiveEntry {
  return { kind: 'movie', id, mediaType, initialStatus };
}

function makeCollectionEntry(id: number, parts: CollectionPayload['parts']): TDeepDiveEntry {
  return {
    kind: 'collection',
    id,
    resolvedData: { id, name: `Collection ${id}`, overview: null, posterPath: null, backdropPath: null, parts },
  };
}

function makeTopByYearEntry(year: string, items: TopMovieItem[]): TDeepDiveEntry {
  const resolvedData: TopByYearResponse = { year, sort: 'rating', items };
  return { kind: 'topByYear', year, sort: 'rating', resolvedData };
}

function makeTopByDecadeEntry(decade: string, items: TopMovieItem[]): TDeepDiveEntry {
  // The cached payload of a decade entry reuses `TopByYearResponse`, whose
  // `year` is required, so `decade` goes into it; only `items` is read by
  // `applyMovieStatusToStack`.
  const resolvedData: TopByYearResponse = { year: decade, sort: 'rating', items };
  return { kind: 'topByDecade', decade, resolvedData };
}

describe('applyMovieStatusToStack — composite (mediaType, tmdbId) identity', () => {
  it('movie/123 update does NOT affect tv/123 entry', () => {
    const movie123 = makeMovieEntry(123, 'movie', NOT_IN_LIBRARY);
    const tv123    = makeMovieEntry(123, 'tv',    NOT_IN_LIBRARY);
    const prev = [movie123, tv123];

    const next = applyMovieStatusToStack(prev, { tmdbId: 123, mediaType: 'movie', status: IN_PLANNED });

    expect(next).not.toBe(prev);
    expect(next[0]).toMatchObject({ kind: 'movie', id: 123, mediaType: 'movie', initialStatus: IN_PLANNED });
    expect(next[1]).toBe(tv123);
    expect(next[1]).toMatchObject({ kind: 'movie', id: 123, mediaType: 'tv', initialStatus: NOT_IN_LIBRARY });
  });

  it('tv/123 update does NOT affect movie/123 entry', () => {
    const movie123 = makeMovieEntry(123, 'movie', IN_NEST);
    const tv123    = makeMovieEntry(123, 'tv',    NOT_IN_LIBRARY);
    const prev = [movie123, tv123];

    const next = applyMovieStatusToStack(prev, { tmdbId: 123, mediaType: 'tv', status: IN_NEST });

    expect(next).not.toBe(prev);
    expect(next[0]).toBe(movie123);
    expect(next[1]).toMatchObject({ kind: 'movie', mediaType: 'tv', initialStatus: IN_NEST });
  });

  it('same-reference no-op when no entries match (preserves context-value identity)', () => {
    const prev = [makeMovieEntry(123, 'movie'), makeMovieEntry(456, 'tv')];

    // 999 is not in the stack.
    const next = applyMovieStatusToStack(prev, { tmdbId: 999, mediaType: 'movie', status: IN_NEST });

    expect(next).toBe(prev);
  });

  it('no-op when only the wrong mediaType matches', () => {
    const prev = [makeMovieEntry(123, 'movie')];

    const next = applyMovieStatusToStack(prev, { tmdbId: 123, mediaType: 'tv', status: IN_NEST });

    expect(next).toBe(prev);
  });

  it('movie update patches matching collection part (movie-only invariant)', () => {
    const part456 = collectionPart(456);
    const prev = [makeCollectionEntry(86311, [collectionPart(123), part456])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 123, mediaType: 'movie', status: IN_PLANNED });

    expect(next).not.toBe(prev);
    const patched = next[0];
    if (patched.kind !== 'collection' || !patched.resolvedData) throw new Error('unreachable');
    expect(patched.resolvedData.parts[0].libraryStatus).toMatchObject(WIRE_PLANNED);
    expect(patched.resolvedData.parts[1]).toBe(part456);
  });

  it('tv update SKIPS collection parts entirely (parts are movie-only per TMDb)', () => {
    // Hypothetical part with the same tmdbId as a tv title. Even if
    // numerically aligned, a tv update must not touch a collection-
    // part's libraryStatus because parts are interpreted as movies.
    const prev = [makeCollectionEntry(86311, [collectionPart(123, WIRE_NEST)])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 123, mediaType: 'tv', status: IN_PLANNED });

    expect(next).toBe(prev);
  });

  it('movie update propagates to BOTH matching movie entry AND collection parts in one pass', () => {
    const prev = [
      makeCollectionEntry(86311, [collectionPart(123, WIRE_NEST)]),
      makeMovieEntry(123, 'movie', IN_NEST),
    ];

    const next = applyMovieStatusToStack(prev, { tmdbId: 123, mediaType: 'movie', status: IN_PLANNED });

    expect(next).not.toBe(prev);
    expect(next[0]).toMatchObject({ kind: 'collection', resolvedData: { parts: [{ libraryStatus: WIRE_PLANNED }] } });
    expect(next[1]).toMatchObject({ kind: 'movie', id: 123, mediaType: 'movie', initialStatus: IN_PLANNED });
  });

  it('movie-only entries with same tmdbId across types coexist after sequential opposite-type updates', () => {
    const prev = [
      makeMovieEntry(123, 'movie', NOT_IN_LIBRARY),
      makeMovieEntry(123, 'tv',    NOT_IN_LIBRARY),
    ];

    const afterMovieAdd = applyMovieStatusToStack(prev,          { tmdbId: 123, mediaType: 'movie', status: IN_NEST });
    const afterTvAdd    = applyMovieStatusToStack(afterMovieAdd, { tmdbId: 123, mediaType: 'tv',    status: IN_PLANNED });

    expect(afterTvAdd[0]).toMatchObject({ mediaType: 'movie', initialStatus: IN_NEST });
    expect(afterTvAdd[1]).toMatchObject({ mediaType: 'tv',    initialStatus: IN_PLANNED });
  });
});

describe('applyMovieStatusToStack — ranking entries (topByYear / topByDecade)', () => {
  it('topByYear: matching movie tmdbId+mediaType item is patched to wishlist wire shape', () => {
    const prev = [makeTopByYearEntry('1999', [topMovieItem({ tmdbId: 603 })])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 603, mediaType: 'movie', status: IN_PLANNED });

    expect(next).not.toBe(prev);
    expect(next[0]).toMatchObject({
      kind:         'topByYear',
      resolvedData: { items: [{ tmdbId: 603, mediaType: 'movie', ...WIRE_PLANNED }] },
    });
  });

  it('topByYear: matching item patched to nest wire shape', () => {
    const prev = [makeTopByYearEntry('1999', [topMovieItem({ tmdbId: 603 })])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 603, mediaType: 'movie', status: IN_NEST });

    expect(next).not.toBe(prev);
    expect(next[0]).toMatchObject({ kind: 'topByYear', resolvedData: { items: [WIRE_NEST] } });
  });

  it('topByYear: tv event does NOT patch movie item with same tmdbId (composite identity)', () => {
    const prev = [makeTopByYearEntry('2012', [topMovieItem({ tmdbId: 123 })])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 123, mediaType: 'tv', status: IN_PLANNED });

    expect(next).toBe(prev);
  });

  it('topByDecade: matching tv tmdbId+mediaType item is patched', () => {
    const prev = [makeTopByDecadeEntry('2010', [topMovieItem({ tmdbId: 87108, mediaType: 'tv' })])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 87108, mediaType: 'tv', status: IN_NEST });

    expect(next).not.toBe(prev);
    expect(next[0]).toMatchObject({
      kind:         'topByDecade',
      resolvedData: { items: [{ tmdbId: 87108, mediaType: 'tv', ...WIRE_NEST }] },
    });
  });

  it('topByDecade: movie event does NOT patch tv item with same tmdbId (composite identity)', () => {
    const prev = [makeTopByDecadeEntry('2010', [topMovieItem({ tmdbId: 87108, mediaType: 'tv' })])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 87108, mediaType: 'movie', status: IN_PLANNED });

    expect(next).toBe(prev);
  });

  it('ranking entry with no matching composite identity returns same reference (no-op)', () => {
    const prev = [makeTopByYearEntry('1999', [topMovieItem({ tmdbId: 1 }), topMovieItem({ tmdbId: 2 })])];

    // 999 is not among the items.
    const next = applyMovieStatusToStack(prev, { tmdbId: 999, mediaType: 'movie', status: IN_NEST });

    expect(next).toBe(prev);
  });

  it('ranking entry with no resolvedData (not yet fetched) is skipped without changing the stack', () => {
    const prev: TDeepDiveEntry[] = [{ kind: 'topByYear', year: '1999', sort: 'rating' }];

    const next = applyMovieStatusToStack(prev, { tmdbId: 603, mediaType: 'movie', status: IN_NEST });

    expect(next).toBe(prev);
  });

  it('non-matching items in the ranking keep reference equality (only the matched item is replaced)', () => {
    const item1 = topMovieItem({ tmdbId: 1 });
    const item2 = topMovieItem({ tmdbId: 2 });
    const item3 = topMovieItem({ tmdbId: 3 });
    const prev = [makeTopByYearEntry('1999', [item1, item2, item3])];

    const next = applyMovieStatusToStack(prev, { tmdbId: 2, mediaType: 'movie', status: IN_NEST });

    const patched = next[0];
    if (patched.kind !== 'topByYear' || !patched.resolvedData) throw new Error('unreachable');
    expect(patched.resolvedData.items[0]).toBe(item1);
    expect(patched.resolvedData.items[2]).toBe(item3);
    expect(patched.resolvedData.items[1]).not.toBe(item2);
  });

  it('end-to-end repro: ranking → movie → collection stack, Add fired from collection layer patches the layer-1 ranking item', () => {
    // Top Movies of 2012 -> a Spider-Man movie -> its franchise -> Add on a
    // franchise part that is the same movie. The ranking content is unmounted
    // while the collection is the visible layer, and Back renders it again from
    // the entry's `resolvedData`: without the patch there its badge stays stale.
    const movieTmdbId = 1930; // The Amazing Spider-Man
    const prev = [
      makeTopByYearEntry('2012', [topMovieItem({ tmdbId: movieTmdbId })]),
      makeMovieEntry(movieTmdbId, 'movie', NOT_IN_LIBRARY),
      makeCollectionEntry(556, [collectionPart(movieTmdbId)]),
    ];

    const next = applyMovieStatusToStack(prev, { tmdbId: movieTmdbId, mediaType: 'movie', status: IN_PLANNED });

    expect(next).not.toBe(prev);
    expect(next[0]).toMatchObject({
      kind:         'topByYear',
      resolvedData: { items: [{ tmdbId: movieTmdbId, mediaType: 'movie', ...WIRE_PLANNED }] },
    });
    expect(next[1]).toMatchObject({ kind: 'movie', id: movieTmdbId, initialStatus: IN_PLANNED });
    expect(next[2]).toMatchObject({ kind: 'collection', resolvedData: { parts: [{ libraryStatus: WIRE_PLANNED }] } });
  });
});

describe('mediaStatusToCollectionPartFields', () => {
  it('inWishlist=true → inLibrary=false, inWatchList=true, inWishList=true', () => {
    expect(mediaStatusToCollectionPartFields({ inNest: false, inWishlist: true }))
      .toEqual({ inLibrary: false, inWatchList: true, inWishList: true });
  });

  it('inNest=true → inLibrary=true, inWatchList=true, inWishList=false', () => {
    expect(mediaStatusToCollectionPartFields({ inNest: true, inWishlist: false }))
      .toEqual({ inLibrary: true, inWatchList: true, inWishList: false });
  });

  it('both false → all fields false (removed-from-library / rollback)', () => {
    expect(mediaStatusToCollectionPartFields({ inNest: false, inWishlist: false }))
      .toEqual({ inLibrary: false, inWatchList: false, inWishList: false });
  });

  it('inWishlist wins when both are true (mutually-exclusive invariant — wishlist takes precedence)', () => {
    expect(mediaStatusToCollectionPartFields({ inNest: true, inWishlist: true }))
      .toEqual({ inLibrary: false, inWatchList: true, inWishList: true });
  });

  // `mediaStatusToCollectionPartFields` only wraps the canonical
  // `statusToWireFields`; a divergent inline copy would fail here.
  it('delegates to the canonical statusToWireFields for every status combination', () => {
    const combos: TLibraryStatus[] = [
      { inNest: false, inWishlist: false },
      { inNest: true,  inWishlist: false },
      { inNest: false, inWishlist: true  },
      { inNest: true,  inWishlist: true  }, // malformed both-true edge
    ];
    for (const status of combos) {
      expect(mediaStatusToCollectionPartFields(status)).toEqual(statusToWireFields(status));
    }
  });
});
