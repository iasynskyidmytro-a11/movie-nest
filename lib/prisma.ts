import type { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '@/lib/create-prisma-client';

/**
 * The limit of one statement of the web app. Above the 5 s that Prisma gives an
 * interactive transaction, and below the 10 s that Prisma lets a query wait for
 * a free connection. What it covers and what it does not:
 * docs/ARCHITECTURE_DECISIONS.md, "Statements of the web app have a time limit".
 */
const STATEMENT_TIMEOUT_MS = 8000;

// `server.js` sets this mark before Next.js starts. A script that imports this
// file runs without it and gets no limit.
const inWebServer = Symbol.for('movienest.server') in globalThis;

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
export const prisma =
  globalForPrisma.prisma ??
  createPrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['error'],
    ...(inWebServer && { statementTimeoutMs: STATEMENT_TIMEOUT_MS }),
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
