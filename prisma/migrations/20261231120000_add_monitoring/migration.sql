-- The numbers that the monitoring collects, and the incidents it records
-- (lib/monitoring/; docs/MONITORING.md).
--
-- Only adds two empty tables: no existing table or row is touched. The app works
-- without them. It then keeps what it collects in memory and says so in one line
-- of the log.

-- CreateTable
CREATE TABLE "MonitoringCounter" (
    "period" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "series" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "value" BIGINT NOT NULL,

    CONSTRAINT "MonitoringCounter_pkey" PRIMARY KEY ("period","name","series","startsAt")
);

-- CreateTable
CREATE TABLE "Incident" (
    "id" TEXT NOT NULL,
    "openKey" TEXT,
    "subsystem" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "openedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL,
    "closedAt" TIMESTAMPTZ(3),
    "closedBecause" TEXT,
    "earlierPeriods" JSONB NOT NULL DEFAULT '[]',
    "variants" JSONB NOT NULL DEFAULT '[]',
    "codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "codesDropped" BOOLEAN NOT NULL DEFAULT false,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "noticeDue" TEXT,
    "noticeClaimedAt" TIMESTAMPTZ(3),
    "noticeSentAt" TIMESTAMPTZ(3),

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Incident_openKey_key" ON "Incident"("openKey");

-- CreateIndex
CREATE INDEX "Incident_createdAt_idx" ON "Incident"("createdAt");
