import { describe, it, expect } from 'vitest';
import { buildStatusFromCardChange } from '@/lib/deep-dive-card-sync';
import { topMovieItem } from '../helpers/media-fixtures';

// The step from what a card sends (`TopMovieCard.onChange`: a change of its
// wire fields) to what is published in the status store.
// `useTopMovieStoreStatus` calls it for every card. The rule: the change is
// merged onto the item first, and then
//   inNest     = inLibrary && !inWishList
//   inWishlist = inWishList

const IN_NEST    = { inLibrary: true,  inWatchList: true, inWishList: false };
const IN_PLANNED = { inLibrary: false, inWatchList: true, inWishList: true  };
const NOWHERE    = { inLibrary: false, inWatchList: false, inWishList: false };

describe('buildStatusFromCardChange', () => {
  it.each([
    // What the card sends on a click, and - when the server refuses - to take it back.
    ['Add to Nest',                                    NOWHERE,    IN_NEST,                { inNest: true,  inWishlist: false }],
    ['Move to Nest from Planned',                      IN_PLANNED, IN_NEST,                { inNest: true,  inWishlist: false }],
    ['Add to Planned',                                 NOWHERE,    IN_PLANNED,             { inNest: false, inWishlist: true  }],
    ['an Add taken back',                              IN_NEST,    NOWHERE,                { inNest: false, inWishlist: false }],
    ['a Move to Nest taken back',                      IN_NEST,    IN_PLANNED,             { inNest: false, inWishlist: true  }],
    // Never sent by a card: both at once. Planned wins, as everywhere else.
    ['both flags at once',                             NOWHERE,    { inLibrary: true, inWishList: true }, { inNest: false, inWishlist: true }],
    // A card may send only what changed: the rest is read from the item.
    ['only inWishList sent',                           IN_NEST,    { inWishList: true },   { inNest: false, inWishlist: true  }],
    ['nothing sent',                                   IN_NEST,    {},                     { inNest: true,  inWishlist: false }],
  ] as const)('%s', (_what, current, changes, status) => {
    expect(buildStatusFromCardChange(topMovieItem(current), changes).status).toEqual(status);
  });

  it('keeps the composite identity: a series stays a series', () => {
    const result = buildStatusFromCardChange(topMovieItem({ tmdbId: 87108, mediaType: 'tv' }), IN_NEST);

    expect([result.tmdbId, result.mediaType]).toEqual([87108, 'tv']);
  });
});
