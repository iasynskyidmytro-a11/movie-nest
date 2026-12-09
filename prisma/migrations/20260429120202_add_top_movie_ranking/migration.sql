-- CreateTable
CREATE TABLE "TopMovieRanking" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "sort" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "mediaType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TopMovieRanking_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TopMovieRanking_tmdbId_mediaType_idx" ON "TopMovieRanking"("tmdbId", "mediaType");

-- CreateIndex
CREATE UNIQUE INDEX "TopMovieRanking_year_sort_rank_key" ON "TopMovieRanking"("year", "sort", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "TopMovieRanking_year_sort_tmdbId_mediaType_key" ON "TopMovieRanking"("year", "sort", "tmdbId", "mediaType");
