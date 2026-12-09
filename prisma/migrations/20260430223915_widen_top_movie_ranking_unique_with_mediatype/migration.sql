-- Widen the (year, sort, rank) unique constraint on TopMovieRanking to also
-- include mediaType. Required because the same (year, sort, rank) tuple is
-- now valid for both mediaType='movie' and mediaType='tv' — for example,
-- (year=1990, sort='rating', rank=1) exists once for the 1990 movie snapshot
-- and once for the 1990s TV snapshot.
--
-- The old constraint is a strict subset of the new one (tighter). Widening
-- never invalidates existing rows, so this migration is safe on populated
-- tables.

-- Drop the narrow unique
DROP INDEX "TopMovieRanking_year_sort_rank_key";

-- Re-create as a wider unique that includes mediaType
CREATE UNIQUE INDEX "TopMovieRanking_year_sort_rank_mediaType_key"
  ON "TopMovieRanking"("year", "sort", "rank", "mediaType");
