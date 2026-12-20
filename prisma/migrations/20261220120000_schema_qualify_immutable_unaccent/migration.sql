-- The function under media_item_title_search_idx names the schema of what it
-- calls. PostgreSQL evaluates an index expression with an empty search_path
-- too (the automatic ANALYZE, pg_restore), and there unaccent() without its
-- schema is not found.
--
-- The function returns the same values as before, so the index is not rebuilt.
CREATE OR REPLACE FUNCTION public.immutable_unaccent(text) RETURNS text AS $$
  SELECT public.unaccent('public.unaccent'::regdictionary, $1)
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;
