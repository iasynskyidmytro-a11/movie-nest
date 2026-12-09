-- Local search index for /api/search DB-first lookup.
--
-- pg_trgm gives fuzzy matching with similarity scoring (handles typos,
-- partial matches, word reordering). unaccent strips diacritics so
-- "Leon" matches stored "Léon" and vice-versa.
--
-- We wrap unaccent() in an IMMUTABLE function because the raw unaccent()
-- is STABLE (depends on dictionary state) and Postgres rejects STABLE
-- functions in index expressions. The wrapper pins the dictionary so
-- the result is deterministic per input.
--
-- The index covers the concatenated lower(unaccent(title)) + originalTitle
-- so a single GIN scan answers queries against either form.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE OR REPLACE FUNCTION immutable_unaccent(text) RETURNS text AS $$
  SELECT unaccent('unaccent', $1)
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;

CREATE INDEX IF NOT EXISTS media_item_title_search_idx
  ON "MediaItem"
  USING GIN (
    (
      lower(immutable_unaccent("title")) || ' ' ||
      lower(coalesce(immutable_unaccent("originalTitle"), ''))
    ) gin_trgm_ops
  );
