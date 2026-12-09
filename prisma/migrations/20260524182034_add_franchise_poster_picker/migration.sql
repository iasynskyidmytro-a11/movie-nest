-- AlterTable
ALTER TABLE "MovieCollection" ADD COLUMN     "postersJson" JSONB;

-- CreateTable
CREATE TABLE "UserMovieCollection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "collectionId" INTEGER NOT NULL,
    "posterPathOverride" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserMovieCollection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserMovieCollection_userId_idx" ON "UserMovieCollection"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UserMovieCollection_userId_collectionId_key" ON "UserMovieCollection"("userId", "collectionId");

-- AddForeignKey
ALTER TABLE "UserMovieCollection" ADD CONSTRAINT "UserMovieCollection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserMovieCollection" ADD CONSTRAINT "UserMovieCollection_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "MovieCollection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
