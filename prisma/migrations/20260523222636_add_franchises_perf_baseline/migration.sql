-- AlterTable
ALTER TABLE "MovieCollection" ADD COLUMN     "weightedRating" DOUBLE PRECISION;

-- CreateIndex (manual — Prisma cannot model JSONB-path expression indexes
-- declaratively). Powers the soft-ref JOIN from MovieCollection to
-- MediaItem in the /franchises sidebar aggregate query. IF NOT EXISTS
-- keeps the migration idempotent under reruns. See Step 2 of
-- docs/plans/FRANCHISES_PAGE.md.
CREATE INDEX IF NOT EXISTS "MediaItem_collectionJson_id_idx"
  ON "MediaItem" (("collectionJson"->>'id'));
