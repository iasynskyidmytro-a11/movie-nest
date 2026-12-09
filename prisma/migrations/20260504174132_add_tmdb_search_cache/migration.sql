-- CreateTable
CREATE TABLE "TmdbSearchCache" (
    "id" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "resultJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TmdbSearchCache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TmdbSearchCache_cacheKey_key" ON "TmdbSearchCache"("cacheKey");

-- CreateIndex
CREATE INDEX "TmdbSearchCache_mediaType_normalizedTitle_year_idx" ON "TmdbSearchCache"("mediaType", "normalizedTitle", "year");

-- CreateIndex
CREATE INDEX "TmdbSearchCache_expiresAt_idx" ON "TmdbSearchCache"("expiresAt");
