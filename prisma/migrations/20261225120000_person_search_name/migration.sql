-- The key by which the people search compares a name with a query: case,
-- accents, the kind of quote, apostrophe or dash and extra spaces make no
-- difference, and letters such as ø and ł become plain ones.
--
-- It names the schema of what it calls: pg_restore computes the column below
-- with an empty search_path. The last four characters of the third list are
-- spaces that \s does not know. unaccent() keeps the accent of letters such as
-- й and ώ, and drops it once NFD has split it off.
--
-- The column keeps the values it was computed with: a later migration that
-- changes this function, or immutable_unaccent(), adds the column anew.
CREATE FUNCTION public.person_search_key(text) RETURNS text AS $$
  SELECT btrim(regexp_replace(
    lower(public.immutable_unaccent(normalize(translate(
      $1,
      U&'\2018\2019\201A\201B\2032\2035' || U&'\201C\201D\201E\201F\2033\2036' || U&'-\2010\2011\2012\2013\2014\2212\00A0\2007\202F\FEFF',
      repeat('''', 6)                    || repeat('"', 6)                     || repeat(' ', 11)
    ), NFD))),
    '\s+', ' ', 'g'
  ))
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;

-- Rewrites the table, which is locked meanwhile.
ALTER TABLE "Person" ADD COLUMN "searchName" TEXT GENERATED ALWAYS AS (public.person_search_key("name")) STORED;
