-- DropIndex
DROP INDEX "MediaItem_tmdbId_key";

-- CreateIndex
CREATE UNIQUE INDEX "MediaItem_tmdbId_mediaType_key" ON "MediaItem"("tmdbId", "mediaType");
