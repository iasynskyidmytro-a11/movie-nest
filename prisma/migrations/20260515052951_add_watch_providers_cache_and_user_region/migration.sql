-- AlterTable
ALTER TABLE "MediaItem" ADD COLUMN     "watchProvidersJson" JSONB,
ADD COLUMN     "watchProvidersSyncedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "region" TEXT NOT NULL DEFAULT 'UA';
