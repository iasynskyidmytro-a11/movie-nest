-- Counters of the request limits, shared by all instances of the app
-- (lib/rate-limit-postgres.ts; used when RATE_LIMIT_STORE=postgres).
--
-- Only adds an empty table. No existing table or row is touched.
-- "keyHash" is an HMAC-SHA-256: no IP address, email address or user id is
-- stored as it is.

-- CreateTable
CREATE TABLE "RateLimitCounter" (
    "keyHash" BYTEA NOT NULL,
    "scope" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "windowEndsAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RateLimitCounter_pkey" PRIMARY KEY ("keyHash")
);

-- CreateIndex
CREATE INDEX "RateLimitCounter_windowEndsAt_idx" ON "RateLimitCounter"("windowEndsAt");
