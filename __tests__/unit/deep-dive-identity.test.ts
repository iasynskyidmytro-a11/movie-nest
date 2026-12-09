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

// Composite media identity invariant: a media item is identified by
// (mediaType, tmdbId) — never by tmdbId alone. TMDb keeps separate
// id sequences for movies and tv shows; numerically the same id can
// name two unrelated entities, so any cross-stack status mutation
// MUST scope by both fields.
//
// These tests cover `applyMovieStatusToStack` — the pure mutation
// extracted from DeepDiveContext's `updateMovieStatusEverywhere`.
// Anything that proves a pure-function invariant here proves the
// same invariant for the live context call.

function makeMovieEntry(
  id: number,
  mediaType: 'movie' | 'tv',
  initial?: TLibraryStatus,
): TDeepDiveEntry {
  return {
    kind:          'movie',
    id,
    mediaType,
    initialStatus: initial,
  };
}

function makePart(
  tmdbId: number,
  libraryStatus = {
    mediaItemId: null,
    userMediaId: null,
    inLibrary:   false,
    inWatchList: false,
    inWishList:  false,
  },
): CollectionPayload['parts'][number] {
  return {
    tmdbId,
    title:       `Part ${tmdbId}`,
    releaseDate: null,
    posterPath:  null,
    voteAverage: null,
    libraryStatus,
  };
}

function makeCollectionEntry(id: number, parts: CollectionPayload['parts']): TDeepDiveEntry {
  return {
    kind: 'collection',
    id,
    resolvedData: {
      id,
      name:         `Collection ${id}`,
      overview:     null,
      posterPath:   null,
      backdropPath: null,
      parts,
    },
  };
}

function makeRankingItem(
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  wireFields = { inLibrary: false, inWatchList: false, inWishList: false },
): TopMovieItem {
  return {
    tmdbId,
    mediaType,
    title:       `Item ${tmdbId}`,
    year:        null,
    posterPath:  null,
    voteAverage: null,
    voteCount:   null,
    ratingRank:  null,
    revenueRank: null,
    revenue:     null,
    overview:    null,
    userMediaId: null,
    ...wireFields,
  };
}

function makeTopByYearEntry(
  year: string,
  items: TopMovieItem[],
  sort: 'rating' | 'revenue' = 'rating',
): TDeepDiveEntry {
  const resolvedData: TopByYearResponse = { year, sort, items };
  return { kind: 'topByYear', year, sort, resolvedData };
}

function makeTopByDecadeEntry(
  decade: string,
  items: TopMovieItem[],
): TDeepDiveEntry {
  // TopByYearResponse.year is required by the type — TV decade
  // payloads carry `decade` on the wire instead but the type-lie is
  // documented in the architecture doc. Reuse the response type and
  // stuff `decade` into `year` for the resolvedData; only `items` is
  // read by `applyMovieStatusToStack`.
  const resolvedData: TopByYearResponse = { year: decade, sort: 'rating', items };
  return { kind: 'topByDecade', decade, resolvedData };
}

describe('applyMovieStatusToStack — composite (mediaType, tmdbId) identity', () => {
  it('movie/123 update does NOT affect tv/123 entry', () => {
    const movie123 = makeMovieEntry(123, 'movie', { inNest: false, inWishlist: false });
    const tv123    = makeMovieEntry(123, 'tv',    { inNest: false, inWishlist: false });
    const prev: TDeepDiveEntry[] = [movie123, tv123];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'movie',
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).not.toBe(prev); // changed
    expect(next[0]).toMatchObject({
      kind:          'movie',
      id:            123,
      mediaType:     'movie',
      initialStatus: { inNest: false, inWishlist: true },
    });
    // tv entry must keep its original status reference
    expect(next[1]).toBe(tv123);
    expect(next[1]).toMatchObject({
      kind:          'movie',
      id:            123,
      mediaType:     'tv',
      initialStatus: { inNest: false, inWishlist: false },
    });
  });

  it('tv/123 update does NOT affect movie/123 entry', () => {
    const movie123 = makeMovieEntry(123, 'movie', { inNest: true, inWishlist: false });
    const tv123    = makeMovieEntry(123, 'tv',    { inNest: false, inWishlist: false });
    const prev: TDeepDiveEntry[] = [movie123, tv123];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'tv',
      status:    { inNest: true, inWishlist: false },
    });

    expect(next).not.toBe(prev);
    expect(next[0]).toBe(movie123); // unchanged
    expect(next[1]).toMatchObject({
      kind:          'movie',
      mediaType:     'tv',
      initialStatus: { inNest: true, inWishlist: false },
    });
  });

  it('same-reference no-op when no entries match (preserves context-value identity)', () => {
    const prev: TDeepDiveEntry[] = [
      makeMovieEntry(123, 'movie'),
      makeMovieEntry(456, 'tv'),
    ];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    999, // not in stack
      mediaType: 'movie',
      status:    { inNest: true, inWishlist: false },
    });

    expect(next).toBe(prev); // identical reference — no churn
  });

  it('no-op when only the wrong mediaType matches', () => {
    const prev: TDeepDiveEntry[] = [makeMovieEntry(123, 'movie')];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'tv',
      status:    { inNest: true, inWishlist: false },
    });

    expect(next).toBe(prev);
  });

  it('movie update patches matching collection part (movie-only invariant)', () => {
    const part123      = makePart(123);
    const part456      = makePart(456);
    const collection   = makeCollectionEntry(86311, [part123, part456]);
    const prev: TDeepDiveEntry[] = [collection];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'movie',
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).not.toBe(prev);
    const patched = next[0];
    expect(patched.kind).toBe('collection');
    if (patched.kind !== 'collection' || !patched.resolvedData) throw new Error('unreachable');
    expect(patched.resolvedData.parts[0].libraryStatus).toMatchObject({
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });
    // Other part untouched (reference equality)
    expect(patched.resolvedData.parts[1]).toBe(part456);
  });

  it('tv update SKIPS collection parts entirely (parts are movie-only per TMDb)', () => {
    // Hypothetical part with the same tmdbId as a tv title. Even if
    // numerically aligned, a tv update must not touch a collection-
    // part's libraryStatus because parts are interpreted as movies.
    const part123    = makePart(123, {
      mediaItemId: null,
      userMediaId: null,
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
    });
    const collection = makeCollectionEntry(86311, [part123]);
    const prev: TDeepDiveEntry[] = [collection];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'tv', // tv update — must skip collection patching
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).toBe(prev); // no entry changed → same reference
  });

  it('movie update propagates to BOTH matching movie entry AND collection parts in one pass', () => {
    const movie123   = makeMovieEntry(123, 'movie', { inNest: true, inWishlist: false });
    const part123    = makePart(123, {
      mediaItemId: null,
      userMediaId: null,
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
    });
    const collection = makeCollectionEntry(86311, [part123]);
    const prev: TDeepDiveEntry[] = [collection, movie123];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'movie',
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).not.toBe(prev);
    // Collection entry patched
    const patchedCollection = next[0];
    if (patchedCollection.kind !== 'collection' || !patchedCollection.resolvedData) throw new Error('unreachable');
    expect(patchedCollection.resolvedData.parts[0].libraryStatus).toMatchObject({
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });
    // Movie entry patched
    expect(next[1]).toMatchObject({
      kind:          'movie',
      id:            123,
      mediaType:     'movie',
      initialStatus: { inNest: false, inWishlist: true },
    });
  });

  it('movie-only entries with same tmdbId across types coexist after sequential opposite-type updates', () => {
    const prev: TDeepDiveEntry[] = [
      makeMovieEntry(123, 'movie', { inNest: false, inWishlist: false }),
      makeMovieEntry(123, 'tv',    { inNest: false, inWishlist: false }),
    ];

    const afterMovieAdd = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'movie',
      status:    { inNest: true, inWishlist: false },
    });
    const afterTvAdd = applyMovieStatusToStack(afterMovieAdd, {
      tmdbId:    123,
      mediaType: 'tv',
      status:    { inNest: false, inWishlist: true },
    });

    // Both entries reflect their own type's update; no cross-talk.
    expect(afterTvAdd[0]).toMatchObject({
      mediaType:     'movie',
      initialStatus: { inNest: true,  inWishlist: false },
    });
    expect(afterTvAdd[1]).toMatchObject({
      mediaType:     'tv',
      initialStatus: { inNest: false, inWishlist: true  },
    });
  });
});

describe('applyMovieStatusToStack — ranking entries (topByYear / topByDecade)', () => {
  it('topByYear: matching movie tmdbId+mediaType item is patched to wishlist wire shape', () => {
    const item = makeRankingItem(603, 'movie');
    const ranking = makeTopByYearEntry('1999', [item]);
    const prev: TDeepDiveEntry[] = [ranking];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    603,
      mediaType: 'movie',
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).not.toBe(prev);
    const patched = next[0];
    if (patched.kind !== 'topByYear' || !patched.resolvedData) throw new Error('unreachable');
    expect(patched.resolvedData.items[0]).toMatchObject({
      tmdbId:      603,
      mediaType:   'movie',
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });
  });

  it('topByYear: matching item patched to nest wire shape', () => {
    const item = makeRankingItem(603, 'movie');
    const ranking = makeTopByYearEntry('1999', [item]);
    const prev: TDeepDiveEntry[] = [ranking];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    603,
      mediaType: 'movie',
      status:    { inNest: true, inWishlist: false },
    });

    expect(next).not.toBe(prev);
    const patched = next[0];
    if (patched.kind !== 'topByYear' || !patched.resolvedData) throw new Error('unreachable');
    expect(patched.resolvedData.items[0]).toMatchObject({
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
    });
  });

  it('topByYear: tv event does NOT patch movie item with same tmdbId (composite identity)', () => {
    const movieItem = makeRankingItem(123, 'movie');
    const ranking = makeTopByYearEntry('2012', [movieItem]);
    const prev: TDeepDiveEntry[] = [ranking];

    // tv update — even though tmdbId matches, mediaType doesn't.
    const next = applyMovieStatusToStack(prev, {
      tmdbId:    123,
      mediaType: 'tv',
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).toBe(prev); // same-reference no-op
  });

  it('topByDecade: matching tv tmdbId+mediaType item is patched', () => {
    const item = makeRankingItem(87108, 'tv');
    const ranking = makeTopByDecadeEntry('2010', [item]);
    const prev: TDeepDiveEntry[] = [ranking];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    87108,
      mediaType: 'tv',
      status:    { inNest: true, inWishlist: false },
    });

    expect(next).not.toBe(prev);
    const patched = next[0];
    if (patched.kind !== 'topByDecade' || !patched.resolvedData) throw new Error('unreachable');
    expect(patched.resolvedData.items[0]).toMatchObject({
      tmdbId:      87108,
      mediaType:   'tv',
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
    });
  });

  it('topByDecade: movie event does NOT patch tv item with same tmdbId (composite identity)', () => {
    const tvItem = makeRankingItem(87108, 'tv');
    const ranking = makeTopByDecadeEntry('2010', [tvItem]);
    const prev: TDeepDiveEntry[] = [ranking];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    87108,
      mediaType: 'movie',
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).toBe(prev);
  });

  it('ranking entry with no matching composite identity returns same reference (no-op)', () => {
    const ranking = makeTopByYearEntry('1999', [
      makeRankingItem(1, 'movie'),
      makeRankingItem(2, 'movie'),
    ]);
    const prev: TDeepDiveEntry[] = [ranking];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    999, // not in items
      mediaType: 'movie',
      status:    { inNest: true, inWishlist: false },
    });

    expect(next).toBe(prev);
  });

  it('ranking entry with no resolvedData (not yet fetched) is skipped without changing the stack', () => {
    const stub: TDeepDiveEntry = { kind: 'topByYear', year: '1999', sort: 'rating' };
    const prev: TDeepDiveEntry[] = [stub];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    603,
      mediaType: 'movie',
      status:    { inNest: true, inWishlist: false },
    });

    expect(next).toBe(prev);
  });

  it('non-matching items in the ranking keep reference equality (only the matched item is replaced)', () => {
    const item1 = makeRankingItem(1, 'movie');
    const item2 = makeRankingItem(2, 'movie');
    const item3 = makeRankingItem(3, 'movie');
    const ranking = makeTopByYearEntry('1999', [item1, item2, item3]);
    const prev: TDeepDiveEntry[] = [ranking];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    2,
      mediaType: 'movie',
      status:    { inNest: true, inWishlist: false },
    });

    const patched = next[0];
    if (patched.kind !== 'topByYear' || !patched.resolvedData) throw new Error('unreachable');
    expect(patched.resolvedData.items[0]).toBe(item1); // untouched reference
    expect(patched.resolvedData.items[2]).toBe(item3); // untouched reference
    expect(patched.resolvedData.items[1]).not.toBe(item2); // patched → new ref
  });

  it('end-to-end repro: ranking → movie → collection stack, Add fired from collection layer patches the layer-1 ranking item', () => {
    // The bug Phase 7 fixes: user opens Top Movies of 2012 → Spider-
    // Man movie → its franchise → Adds a franchise part (which is the
    // same Spider-Man movie). Pre-fix: ranking entry's resolvedData
    // stayed stale because the listener was unmounted while
    // collection was the visible layer. Post-fix: stack-local patch
    // touches the ranking entry's cached items too.
    const movieTmdbId = 1930; // The Amazing Spider-Man
    const rankingItem = makeRankingItem(movieTmdbId, 'movie');
    const ranking    = makeTopByYearEntry('2012', [rankingItem]);
    const movie      = makeMovieEntry(movieTmdbId, 'movie', { inNest: false, inWishlist: false });
    const collection = makeCollectionEntry(556, [makePart(movieTmdbId)]);
    const prev: TDeepDiveEntry[] = [ranking, movie, collection];

    const next = applyMovieStatusToStack(prev, {
      tmdbId:    movieTmdbId,
      mediaType: 'movie',
      status:    { inNest: false, inWishlist: true },
    });

    expect(next).not.toBe(prev);

    // Layer 1 — ranking entry patched (Phase 7 fix).
    const patchedRanking = next[0];
    if (patchedRanking.kind !== 'topByYear' || !patchedRanking.resolvedData) throw new Error('unreachable');
    expect(patchedRanking.resolvedData.items[0]).toMatchObject({
      tmdbId:      movieTmdbId,
      mediaType:   'movie',
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });

    // Layer 2 — movie entry patched (existing).
    expect(next[1]).toMatchObject({
      kind:          'movie',
      id:            movieTmdbId,
      initialStatus: { inNest: false, inWishlist: true },
    });

    // Layer 3 — collection part patched (existing).
    const patchedCollection = next[2];
    if (patchedCollection.kind !== 'collection' || !patchedCollection.resolvedData) throw new Error('unreachable');
    expect(patchedCollection.resolvedData.parts[0].libraryStatus).toMatchObject({
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });
  });
});

describe('mediaStatusToCollectionPartFields', () => {
  it('inWishlist=true → inLibrary=false, inWatchList=true, inWishList=true', () => {
    expect(mediaStatusToCollectionPartFields({ inNest: false, inWishlist: true })).toEqual({
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });
  });

  it('inNest=true → inLibrary=true, inWatchList=true, inWishList=false', () => {
    expect(mediaStatusToCollectionPartFields({ inNest: true, inWishlist: false })).toEqual({
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
    });
  });

  it('both false → all fields false (removed-from-library / rollback)', () => {
    expect(mediaStatusToCollectionPartFields({ inNest: false, inWishlist: false })).toEqual({
      inLibrary:   false,
      inWatchList: false,
      inWishList:  false,
    });
  });

  it('inWishlist wins when both are true (mutually-exclusive invariant — wishlist takes precedence)', () => {
    // Documents the precedence rule the helper enforces. Caller should
    // never pass both true (model is mutually exclusive), but the
    // helper picks wishlist deterministically rather than producing
    // an incoherent triple.
    expect(mediaStatusToCollectionPartFields({ inNest: true, inWishlist: true })).toEqual({
      inLibrary:   false,
      inWatchList: true,
      inWishList:  true,
    });
  });

  // Phase C Step 0 — delegation equivalence. mediaStatusToCollectionPartFields
  // is now a thin re-export of the canonical statusToWireFields. This
  // pins that the two stay byte-identical across all four status
  // combinations forever; if anyone ever re-introduces a divergent
  // inline copy, this fails.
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
