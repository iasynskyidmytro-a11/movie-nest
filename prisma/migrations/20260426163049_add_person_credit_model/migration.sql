-- CreateTable
CREATE TABLE "PersonCredit" (
    "id" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "tmdbCreditId" TEXT NOT NULL,
    "mediaId" INTEGER NOT NULL,
    "mediaType" TEXT NOT NULL,
    "title" TEXT,
    "originalTitle" TEXT,
    "character" TEXT,
    "job" TEXT,
    "department" TEXT,
    "releaseDate" TIMESTAMP(3),
    "posterPath" TEXT,
    "popularity" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonCredit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PersonCredit_tmdbCreditId_key" ON "PersonCredit"("tmdbCreditId");

-- CreateIndex
CREATE INDEX "PersonCredit_personId_idx" ON "PersonCredit"("personId");

-- CreateIndex
CREATE INDEX "PersonCredit_mediaId_idx" ON "PersonCredit"("mediaId");

-- CreateIndex
CREATE INDEX "PersonCredit_department_idx" ON "PersonCredit"("department");

-- CreateIndex
CREATE INDEX "PersonCredit_releaseDate_idx" ON "PersonCredit"("releaseDate");

-- AddForeignKey
ALTER TABLE "PersonCredit" ADD CONSTRAINT "PersonCredit_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;
