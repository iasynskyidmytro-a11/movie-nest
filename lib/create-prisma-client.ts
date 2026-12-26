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
  /**
   * How long one statement may run before PostgreSQL cancels it, its wait for a
   * lock included. No limit when left out.
   */
  statementTimeoutMs?: number;
};

/**
 * The address with `statement_timeout` among its `options`, the settings
 * PostgreSQL takes when a connection starts. The rest of the address stays;
 * `options` it already has come after ours, so a limit named there wins.
 *
 * An address that is missing or unreadable is returned as it is: Prisma reports
 * it at the first query, and the error of `new URL` would carry the password.
 */
function withStatementTimeout(address: string | undefined, ms: number): string | undefined {
  if (!address || !URL.canParse(address)) return address;
  const target = new URL(address);
  const options = [`-c statement_timeout=${ms}`, target.searchParams.get('options')];
  target.searchParams.set('options', options.filter(Boolean).join(' '));
  return target.toString();
}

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
  const { log, url, statementTimeoutMs } = settings;
  if ('url' in settings && !url?.trim()) {
    throw new Error('[prisma] the address of the database was given but is empty');
  }
  const address = statementTimeoutMs
    ? withStatementTimeout(url ?? process.env.DATABASE_URL, statementTimeoutMs)
    : url;
  return new PrismaClient({
    ...(log && { log }),
    ...(address && { datasources: { db: { url: address } } }),
  });
}
