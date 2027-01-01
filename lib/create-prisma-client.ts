import { PrismaClient, type Prisma } from '@prisma/client';
import { countEvent, mayWriteLine } from '@/lib/monitoring';

type Settings = {
  /**
   * What the client prints; nothing when left out. The text of an error has the
   * address of the database in it, so 'error' prints it in development only. In
   * any other process one line names the call that failed.
   */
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
  /** How long a statement may wait for a lock. As long as it may run when left out. */
  lockTimeoutMs?: number;
  /** The most connections of the pool. Prisma's own number when left out. */
  connections?: number;
};

type Limits = Pick<Settings, 'statementTimeoutMs' | 'lockTimeoutMs' | 'connections'>;

/**
 * The address with the time limits among its `options`, the settings
 * PostgreSQL takes when a connection starts. The rest of the address stays;
 * `options` it already has come after ours, so a limit named there wins.
 *
 * An address that is missing or unreadable is returned as it is: Prisma reports
 * it at the first query, and the error of `new URL` would carry the password.
 */
function withLimits(address: string | undefined, { statementTimeoutMs, lockTimeoutMs, connections }: Limits): string | undefined {
  if (!address || !URL.canParse(address)) return address;
  const target = new URL(address);
  const options = [
    statementTimeoutMs && `-c statement_timeout=${statementTimeoutMs}`,
    lockTimeoutMs && `-c lock_timeout=${lockTimeoutMs}`,
    target.searchParams.get('options'),
  ].filter(Boolean).join(' ');
  if (options) target.searchParams.set('options', options);
  if (connections) target.searchParams.set('connection_limit', String(connections));
  return target.toString();
}

/** What an error event names, if it is a method of the client: the engine reports its own failures too, by its internal names. */
function failedCall(client: PrismaClient, target: string): string {
  const method = target.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], client);
  return typeof method === 'function' ? target : 'the engine';
}

/**
 * The one place that makes a Prisma client: the app's (`lib/prisma.ts`), that of
 * the monitoring (`lib/monitoring/start.ts`), the one of a script, those of the tests. Every call makes a client with a
 * connection pool of its own; whoever asked for it disconnects it.
 *
 * - Importing this file does nothing, and it reads no .env file. A process
 *   loads its variables itself, before its other imports.
 * - A missing DATABASE_URL is not an error here but at the first query: the
 *   module of the app's client is also loaded where no query is made.
 */
export function createPrismaClient(settings: Settings = {}): PrismaClient {
  const { log, url, ...limits } = settings;
  if ('url' in settings && !url?.trim()) {
    throw new Error('[prisma] the address of the database was given but is empty');
  }
  const address = Object.values(limits).some(Boolean) ? withLimits(url ?? process.env.DATABASE_URL, limits) : url;
  const database = address && { datasources: { db: { url: address } } };
  if (process.env.NODE_ENV === 'development' || !log?.includes('error')) {
    return new PrismaClient({ ...(log && { log }), ...database });
  }

  const others = log.filter((level) => level !== 'error');
  const client = new PrismaClient({ log: [...others, { emit: 'event', level: 'error' }], ...database });
  client.$on('error', ({ target }) => {
    const call = failedCall(client, target);
    countEvent('database.failed_queries');
    if (mayWriteLine(`[prisma] ${call} failed`)) console.error(`[prisma] ${call} failed`);
  });
  return client;
}
