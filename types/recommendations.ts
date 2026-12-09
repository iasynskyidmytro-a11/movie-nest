// Payload of `GET /api/media/[mediaType]/[tmdbId]/recommendations`, used by the
// deep-dive modal through `lib/mappers/recommendation-to-card.ts`.
//   SlimRecommendation - exactly what `MediaItem.recommendationsJson` stores.
//   RecommendationItem - the wire shape: slim + per-request `libraryStatus`.
// `libraryStatus` is NEVER persisted: `MediaItem` is shared catalog and carries
// no per-user state (CATALOG_MODEL.md), so the route overlays it from the
// caller's `UserMedia` rows on every request. Field names mirror
// `CollectionPayload.parts[].libraryStatus` so both feed the same card mappers.

export type SlimRecommendation = {
  tmdbId:      number;
  // Read off TMDb's per-item `media_type`, not assumed from the source title.
  // A tv source yields tv items; identity downstream is the composite
  // (mediaType, tmdbId) because TMDb's id spaces overlap.
  mediaType:   'movie' | 'tv';
  title:       string;
  releaseDate: string | null;
  posterPath:  string | null;
  voteAverage: number | null;
  voteCount:   number | null;
};

export type RecommendationItem = SlimRecommendation & {
  libraryStatus: {
    mediaItemId: string | null;
    userMediaId: string | null;
    inLibrary:   boolean;
    inWatchList: boolean;
    inWishList:  boolean;
  };
};

export type RecommendationsPayload = {
  sourceTmdbId:    number;
  sourceMediaType: 'movie' | 'tv';
  sourceTitle:     string;
  // TMDb's ordering is preserved end-to-end — that ordering IS the relevance
  // signal. Never re-sort. May be empty (title with no recommendations, or a
  // 404 cached as an empty list).
  items: RecommendationItem[];
};
