-- AlterTable
ALTER TABLE "MediaItem" ADD COLUMN     "recommendationsJson" JSONB,
ADD COLUMN     "recommendationsSyncedAt" TIMESTAMP(3);
