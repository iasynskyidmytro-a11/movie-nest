-- Backfill `UserMedia.bucketEnteredAt` for rows that existed before
-- the column was introduced. After backfill, every row has a
-- non-null value equal to its original `createdAt` (the only
-- timestamp we have for "entered current bucket" pre-feature).
--
-- Idempotent via the IS NULL guard: safe to re-run, no-op once
-- complete.
UPDATE "UserMedia"
   SET "bucketEnteredAt" = "createdAt"
 WHERE "bucketEnteredAt" IS NULL;
