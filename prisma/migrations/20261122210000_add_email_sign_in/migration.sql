-- CreateTable
CREATE TABLE "EmailSignIn" (
    "id" TEXT NOT NULL,
    "emailNormalized" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "windowAttempts" INTEGER NOT NULL DEFAULT 0,
    "windowStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSignIn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmailSignIn_emailNormalized_key" ON "EmailSignIn"("emailNormalized");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSignIn_tokenHash_key" ON "EmailSignIn"("tokenHash");

-- CreateIndex
CREATE INDEX "EmailSignIn_expiresAt_idx" ON "EmailSignIn"("expiresAt");
