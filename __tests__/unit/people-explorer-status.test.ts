import { describe, it, expect } from 'vitest';
import { wireToStatus } from '@/components/people/people-types';

// Pins the People-specific wire → TLibraryStatus derivation (Phase C.1).
//
// The non-obvious correctness decision under test: `inNest` derives
// from `inLibrary`, NOT from the conventional `inWatchList && !inWishList`
// formula other surfaces' DTOs use. The People route
// (app/api/people/[id]/route.ts) documents `inWatchList` as a legacy /
// non-authoritative column and sets `inLibrary = hasUserMedia && !inWishList`
// as the authoritative owned-in-Nest flag. A future "consistency"
// refactor that swaps wireToStatus to the inWatchList formula would
// regress owned credits with legacy inWatchList=false to "Add to Nest";
// this test fails loudly if that happens.

describe('wireToStatus (People filmography fallback derivation)', () => {
  it('owned in Nest (inLibrary=true) → { inNest: true, inWishlist: false }', () => {
    expect(wireToStatus({
      mediaItemId: 'mi', userMediaId: 'um',
      inLibrary: true, inWatchList: true, inWishList: false,
    })).toEqual({ inNest: true, inWishlist: false });
  });

  it('CRITICAL legacy case: inLibrary=true but inWatchList=false still → inNest:true', () => {
    // The whole point of deriving from inLibrary, not inWatchList.
    expect(wireToStatus({
      mediaItemId: 'mi', userMediaId: 'um',
      inLibrary: true, inWatchList: false, inWishList: false,
    })).toEqual({ inNest: true, inWishlist: false });
  });

  it('wishlisted (inWishList=true) → { inNest: false, inWishlist: true }', () => {
    expect(wireToStatus({
      mediaItemId: 'mi', userMediaId: 'um',
      inLibrary: false, inWatchList: true, inWishList: true,
    })).toEqual({ inNest: false, inWishlist: true });
  });

  it('not in library (all false) → { inNest: false, inWishlist: false }', () => {
    expect(wireToStatus({
      mediaItemId: null, userMediaId: null,
      inLibrary: false, inWatchList: false, inWishList: false,
    })).toEqual({ inNest: false, inWishlist: false });
  });

  it('ignores inWatchList entirely (it is non-authoritative for People status)', () => {
    // Same inLibrary/inWishList, different inWatchList → identical result.
    const base = { mediaItemId: 'mi', userMediaId: 'um', inLibrary: true, inWishList: false };
    expect(wireToStatus({ ...base, inWatchList: true }))
      .toEqual(wireToStatus({ ...base, inWatchList: false }));
  });
});
