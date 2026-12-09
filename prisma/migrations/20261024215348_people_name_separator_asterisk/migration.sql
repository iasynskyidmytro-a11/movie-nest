-- Switch the separator of the denormalized people-name strings on MediaItem
-- (director / writer / actors) from ", " to " * ". TMDb person names can
-- contain commas ("Meghan, Duchess of Sussex", "Ray Parker, Jr."), so every
-- comma-based reader split those names in two. See lib/people-names.ts.
--
-- Step 1: rewrite every ", " as " * ". This also splits the comma-names that
-- are legitimately part of a single person's name; step 2 repairs those.
UPDATE "MediaItem"
SET director = replace(director, ', ', ' * '),
    writer   = replace(writer,   ', ', ' * '),
    actors   = replace(actors,   ', ', ' * ')
WHERE director LIKE '%, %' OR writer LIKE '%, %' OR actors LIKE '%, %';

-- Step 2: re-merge the comma-names we know about. Person.name is the
-- dictionary: for every cached person whose name contains ", ", turn its
-- freshly-split form ("Meghan * Duchess of Sussex") back into the name.
-- Comma-names not yet cached in Person stay split until the title is next
-- rewritten from TMDb (refresh:stale-rows / refresh:from-changes /
-- backfill-cast-and-creators) — the same visible state as before this
-- migration, so nothing regresses.
DO $$
DECLARE
  r RECORD;
  split_form TEXT;
BEGIN
  FOR r IN SELECT DISTINCT name FROM "Person" WHERE name LIKE '%, %' LOOP
    split_form := replace(r.name, ', ', ' * ');
    UPDATE "MediaItem"
    SET director = replace(director, split_form, r.name),
        writer   = replace(writer,   split_form, r.name),
        actors   = replace(actors,   split_form, r.name)
    WHERE position(split_form IN director) > 0
       OR position(split_form IN writer)   > 0
       OR position(split_form IN actors)   > 0;
  END LOOP;
END $$;
