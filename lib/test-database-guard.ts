// Safety check for tests that run against a REAL PostgreSQL database (they
// create, change and delete rows and apply migrations): only a throwaway
// database somebody deliberately set up and marked may be used. A name proves
// nothing ("test" in it is not enough); both halves must pass, and there is
// deliberately NO override - no flag, no environment variable.
//
//   1. The connection string, before connecting (`checkTestDatabaseUrl`):
//      everything lib/local-database-guard.ts requires of a local database;
//      a database name that says "test"; and NOT the PostgreSQL server the
//      app uses (same computer + same port = same server, whatever the
//      database name) - tests may lock tables, so the whole server must be
//      disposable.
//
//   2. The live database, read-only (`checkConnectedTestDatabase`): the
//      connection landed in the named database; it carries the marker
//      comment, which the tests never write - whoever created the database
//      does, once: a person, or CI for the container it has just started - so
//      a working database, a copy or anybody else's cannot have it by
//      accident; and it holds only test data (no user outside the test mail
//      domain, an empty catalogue).
//
// By convention in the test files, migrations run with `prisma migrate
// deploy` only (never a reset or force push), and only rows the run created
// are deleted.

import { checkLocalDatabase, type GuardEnv, type LocalDatabaseTarget } from '@/lib/local-database-guard';

/** `COMMENT ON DATABASE <name> IS '<this>'` - set on a throwaway database by the person, or the CI job, that created it. */
export const TEST_DATABASE_MARKER = 'movienest:disposable-test-database';

/** Every user a database test creates has an address in this (unroutable) domain. */
export const TEST_USER_EMAIL_DOMAIN = 'db-test.invalid';

export type TestDatabaseCheck =
  | { ok: true; target: LocalDatabaseTarget }
  | { ok: false; reasons: string[] };

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function serverOf(raw: string): { loopback: boolean; host: string; port: string } | null {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    return { loopback: LOOPBACK_HOSTS.has(host), host, port: url.port || '5432' };
  } catch {
    return null;
  }
}

/**
 * Half 1: the connection string. `env` is the environment the app would run
 * with; `workingUrls` are the app's own connection strings from wherever
 * they are kept (environment, .env files) - the test database must not be on
 * the same server as any of them. Pure: no network, no database.
 */
export function checkTestDatabaseUrl(
  testUrl: string | undefined,
  env: GuardEnv,
  workingUrls: ReadonlyArray<string | undefined>,
): TestDatabaseCheck {
  const raw = (testUrl ?? '').trim();
  if (!raw) return { ok: false, reasons: ['TEST_DATABASE_URL is not set'] };

  const reasons: string[] = [];
  const local = checkLocalDatabase({ ...env, DATABASE_URL: raw, DIRECT_URL: '' });
  if (!local.ok) reasons.push(...local.reasons.map((r) => r.replace(/DATABASE_URL/g, 'TEST_DATABASE_URL')));

  const target = local.ok ? local.target : undefined;
  if (target && !/(^|[_-])test([_-]|$)/i.test(target.database)) {
    reasons.push(`the database name "${target.database}" does not say "test" (expected something like movienest_test)`);
  }

  const mine = serverOf(raw);
  for (const working of workingUrls) {
    const value = (working ?? '').trim();
    if (!value) continue;
    if (value === raw) {
      reasons.push('TEST_DATABASE_URL is the same connection string the app itself uses');
      continue;
    }
    const theirs = serverOf(value);
    if (!mine || !theirs) continue;
    const sameMachine = (mine.loopback && theirs.loopback) || mine.host === theirs.host;
    if (sameMachine && mine.port === theirs.port) {
      reasons.push(`TEST_DATABASE_URL points at the PostgreSQL server the app itself uses (port ${mine.port}); tests need a separate, throwaway server`);
    }
  }

  const unique = reasons.filter((reason, index) => reasons.indexOf(reason) === index);
  if (unique.length > 0 || !target) return { ok: false, reasons: unique };
  return { ok: true, target };
}

/** The little of a database client the live check needs. */
export type QueryRunner = {
  $queryRawUnsafe<T = unknown>(query: string): Promise<T>;
};

/**
 * Half 2: the database behind the connection. Read-only. Returns every
 * reason for a refusal; an empty list means the database may be used.
 */
export async function checkConnectedTestDatabase(db: QueryRunner, expectedDatabase: string): Promise<string[]> {
  const reasons: string[] = [];

  const [identity] = await db.$queryRawUnsafe<Array<{ name: string; marker: string | null }>>(
    `SELECT current_database()::text AS name, shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname = current_database()`,
  );
  if (!identity) return ['the database did not say what it is'];

  if (identity.name !== expectedDatabase) {
    reasons.push(`connected to "${identity.name}", not to "${expectedDatabase}" as the connection string says`);
  }
  if (identity.marker !== TEST_DATABASE_MARKER) {
    reasons.push(
      `the database is not marked as a throwaway test database. A person marks it once, when creating it: COMMENT ON DATABASE "${expectedDatabase}" IS '${TEST_DATABASE_MARKER}';`,
    );
  }

  const [tables] = await db.$queryRawUnsafe<Array<{ users: boolean; media: boolean }>>(
    `SELECT to_regclass('public."User"') IS NOT NULL AS users, to_regclass('public."MediaItem"') IS NOT NULL AS media`,
  );
  if (tables?.users) {
    const [row] = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM "User" WHERE email NOT LIKE '%@${TEST_USER_EMAIL_DOMAIN}'`,
    );
    if ((row?.n ?? 0) > 0) reasons.push(`the database holds ${row.n} user(s) that are not test users`);
  }
  if (tables?.media) {
    const [row] = await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "MediaItem"`);
    if ((row?.n ?? 0) > 0) reasons.push(`the database holds a catalogue (${row.n} titles) - it looks like a real one or a copy of one`);
  }

  return reasons;
}

export function testDatabaseRefusal(reasons: string[]): Error {
  return new Error(
    [
      'Refusing to run database tests: they create, change and delete rows and work only against a marked throwaway test database.',
      ...reasons.map((reason) => `  - ${reason}`),
      'Nothing was written. There is no flag or variable that overrides this check.',
    ].join('\n'),
  );
}
