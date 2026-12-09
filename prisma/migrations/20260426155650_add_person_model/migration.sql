-- CreateTable
CREATE TABLE "Person" (
    "id" TEXT NOT NULL,
    "tmdbPersonId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "originalName" TEXT,
    "profilePath" TEXT,
    "knownForDept" TEXT,
    "gender" INTEGER,
    "birthday" TIMESTAMP(3),
    "deathday" TIMESTAMP(3),
    "placeOfBirth" TEXT,
    "biography" TEXT,
    "popularity" DOUBLE PRECISION,
    "imdbId" TEXT,
    "alsoKnownAs" JSONB,
    "detailsSyncedAt" TIMESTAMP(3),
    "creditsSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Person_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Person_tmdbPersonId_key" ON "Person"("tmdbPersonId");
