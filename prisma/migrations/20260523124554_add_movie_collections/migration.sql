-- AlterTable
ALTER TABLE "MediaItem" ADD COLUMN     "collectionJson" JSONB;

-- CreateTable
CREATE TABLE "MovieCollection" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "overview" TEXT,
    "posterPath" TEXT,
    "backdropPath" TEXT,
    "partsJson" JSONB NOT NULL,
    "tmdbDeletedAt" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MovieCollection_pkey" PRIMARY KEY ("id")
);
