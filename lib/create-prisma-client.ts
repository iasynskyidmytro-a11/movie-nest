import { PrismaClient, type Prisma } from '@prisma/client';

type Settings = {
  /** What the client prints; Prisma's own default when left out. */
  log?: Prisma.LogLevel[];
  /**
   * A database other than the one DATABASE_URL names. Given but empty, it is
   * refused: Prisma can fall back to DATABASE_URL then, and a test or a script
   * that asked for its own database would work on the app's.
   */
  url?: string;
};

/**
 * The one place that makes a Prisma client: the app's (`lib/prisma.ts`), the
 * one of a script, those of the tests. Every call makes a client with a
 * connection pool of its own; whoever asked for it disconnects it.
 *
 * - Importing this file does nothing, and it reads no .env file. A process
 *   loads its variables itself, before its other imports.
 * - A missing DATABASE_URL is not an error here but at the first query: the
 *   module of the app's client is also loaded where no query is made.
 */
export function createPrismaClient(settings: Settings = {}): PrismaClient {
  const { log, url } = settings;
  if ('url' in settings && !url?.trim()) {
    throw new Error('[prisma] the address of the database was given but is empty');
  }
  return new PrismaClient({
    ...(log && { log }),
    ...(url && { datasources: { db: { url } } }),
  });
}
