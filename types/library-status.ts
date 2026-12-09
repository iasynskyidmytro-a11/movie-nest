// App-level library status of one title: owned in Nest, queued in Wishlist, or
// neither. The flags are mutually exclusive; for malformed input (both true)
// `inWishlist` wins, as in `mediaStatusToCollectionPartFields`
// (contexts/deep-dive-context.tsx).
//
// Distinct from the wire format `{ inLibrary, inWatchList, inWishList }` on
// CollectionPayload.parts and MovieFromSearch (mirrored by TopMovieItem).
// Mappers translate: inWatchList && !inWishList → inNest, inWishList →
// inWishlist; the reverse is mediaStatusToCollectionPartFields. Keep the
// boundary explicit; do not rename the API field names.
export type TLibraryStatus = {
  inNest:     boolean;
  inWishlist: boolean;
};
