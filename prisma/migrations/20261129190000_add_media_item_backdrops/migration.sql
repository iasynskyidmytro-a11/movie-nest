-- AlterTable
ALTER TABLE "MediaItem" ADD COLUMN     "backdropsJson" JSONB,
ADD COLUMN     "backdropsSyncedAt" TIMESTAMP(3);
