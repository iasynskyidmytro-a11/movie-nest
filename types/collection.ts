// Payload of `GET /api/collections/[id]`, used by the deep-dive modal, the
// franchise visibility probe in `components/media-details.tsx` and
// `lib/mappers/collection-part-to-card.ts`. Per-part `libraryStatus` is
// user-scoped: filled from the caller's `UserMedia` rows on each request
// (`app/api/collections/[id]/route.ts`).
export type CollectionPayloadPart = {
  tmdbId:      number;
  title:       string;
  releaseDate: string | null;
  posterPath:  string | null;
  voteAverage: number | null;
  libraryStatus: {
    mediaItemId: string | null;
    userMediaId: string | null;
    inLibrary:   boolean;
    inWatchList: boolean;
    inWishList:  boolean;
  };
};

export type CollectionPayload = {
  id:           number;
  name:         string;
  overview:     string | null;
  posterPath:   string | null;
  backdropPath: string | null;
  // Released films only - the >= 2 franchise rule and every count read these.
  parts: CollectionPayloadPart[];
  // Not out yet (a future date, or none announced), by date, undated last.
  // Optional: read as none when absent.
  upcomingParts?: CollectionPayloadPart[];
};
