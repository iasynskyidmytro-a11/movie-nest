-- TMDb's mark `adult` on a title, on a person and on a work of a filmography.
-- It only adds: no row is read or rewritten, and every existing row is `false`
-- until an answer of TMDb says otherwise.
--
-- NOT NULL: a condition "not marked" drops a row with NULL, and ordinary titles
-- would disappear.

-- AlterTable
ALTER TABLE "MediaItem" ADD COLUMN     "adult" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Person" ADD COLUMN     "adult" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PersonCredit" ADD COLUMN     "adult" BOOLEAN NOT NULL DEFAULT false;
