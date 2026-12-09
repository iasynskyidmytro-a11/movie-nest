-- AlterTable
ALTER TABLE "MediaItem" ADD COLUMN     "postersJson" JSONB,
ADD COLUMN     "postersSyncedAt" TIMESTAMP(3);
