// Safety check for scripts that WRITE test data (seed scripts): they may run
// only against a local development database, never against a deployed one.
//
// No single signal is trusted (NODE_ENV is unset in most shells, a connection
// string can be pasted from another environment, production can sit behind a
// local-looking address), so it refuses when ANY of these looks wrong:
//   1. NODE_ENV is "production";
//   2. a hosting platform's own container variables are set;
//   3. DATABASE_URL is missing, unparsable, not PostgreSQL, names no database,
//      or its host is not this computer (taken from the parsed URL, so a
//      string that merely contains "@localhost" does not pass);
//   4. DIRECT_URL (when set) fails the same test or points at another
//      database than DATABASE_URL - a half-switched configuration;
//   5. NEXTAUTH_URL / NEXT_PUBLIC_APP_URL (when set) are public addresses:
//      the setup is for a deployed site, and a tunnel to production looks local.
//
// "This computer" means loopback names only: Docker service names such as
// `db` or `postgres` are refused, since a production database is called that
// too. There is deliberately NO override (flag or variable); fix the setup.
// Pure and synchronous (no network, no database), so it runs before a
// database client exists.

export type GuardEnv = Record<string, string | undefined>;

export type LocalDatabaseTarget = {
  host: string;
  port: string;
  database: string;
};

export type LocalDatabaseCheck =
  | { ok: true; target: LocalDatabaseTarget }
  | { ok: false; reasons: string[] };

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

// Set by the platform itself inside its build and runtime containers.
const HOSTING_VARIABLES = new Set([
  'VERCEL',
  'VERCEL_ENV',
  'FLY_APP_NAME',
  'RENDER',
  'RENDER_SERVICE_ID',
  'DYNO',
  'HEROKU_APP_NAME',
  'KUBERNETES_SERVICE_HOST',
  'K_SERVICE',
  'AWS_LAMBDA_FUNCTION_NAME',
]);
const HOSTING_PREFIXES = ['RAILWAY_'];

const isLoopback = (hostname: string) => LOOPBACK_HOSTS.has(hostname.toLowerCase());

function inspectDatabaseUrl(
  name: string,
  raw: string,
): { target?: LocalDatabaseTarget; problems: string[] } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // The raw value is not echoed: it may contain a password.
    return { problems: [`${name} cannot be parsed as a URL`] };
  }

  const problems: string[] = [];
  // Password masked, query string left out (it can carry secrets too).
  const shown = `${url.protocol}//${url.username ? `${url.username}:***@` : ''}${url.host}${url.pathname}`;

  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    problems.push(`${name} is not a PostgreSQL connection string (${url.protocol})`);
  }
  if (!isLoopback(url.hostname)) {
    problems.push(`${name} does not point at this computer: ${shown}`);
  }
  // libpq-style parameters that redirect the connection elsewhere.
  for (const param of ['host', 'hostaddr']) {
    if (url.searchParams.has(param)) {
      problems.push(`${name} carries a "${param}" parameter that overrides the host`);
    }
  }
  let database = url.pathname.replace(/^\//, '');
  try {
    database = decodeURIComponent(database);
  } catch {
    /* keep the raw path */
  }
  if (!database) problems.push(`${name} names no database`);

  return {
    target: { host: url.hostname, port: url.port || '5432', database },
    problems,
  };
}

/**
 * Decides whether the environment describes a local development database.
 * Returns every reason for a refusal, not just the first one.
 */
export function checkLocalDatabase(env: GuardEnv): LocalDatabaseCheck {
  const reasons: string[] = [];

  if ((env.NODE_ENV ?? '').trim().toLowerCase() === 'production') {
    reasons.push('NODE_ENV is "production"');
  }

  const hostingMarkers = Object.keys(env)
    .filter((key) => (env[key] ?? '') !== '')
    .filter((key) => HOSTING_VARIABLES.has(key) || HOSTING_PREFIXES.some((p) => key.startsWith(p)))
    .sort();
  if (hostingMarkers.length > 0) {
    const listed = hostingMarkers.slice(0, 4).join(', ') + (hostingMarkers.length > 4 ? ', ...' : '');
    reasons.push(`this is a hosting platform, not a developer's computer (${listed} is set)`);
  }

  let target: LocalDatabaseTarget | undefined;
  const databaseUrl = (env.DATABASE_URL ?? '').trim();
  if (!databaseUrl) {
    reasons.push('DATABASE_URL is not set');
  } else {
    const inspected = inspectDatabaseUrl('DATABASE_URL', databaseUrl);
    reasons.push(...inspected.problems);
    target = inspected.target;
  }

  const directUrl = (env.DIRECT_URL ?? '').trim();
  if (directUrl) {
    const inspected = inspectDatabaseUrl('DIRECT_URL', directUrl);
    reasons.push(...inspected.problems);
    const other = inspected.target;
    if (target && other && isLoopback(target.host) && isLoopback(other.host)) {
      // `localhost` and `127.0.0.1` are the same machine; port and database
      // must match exactly.
      if (target.port !== other.port || target.database !== other.database) {
        reasons.push('DATABASE_URL and DIRECT_URL point at different databases');
      }
    }
  }

  for (const name of ['NEXTAUTH_URL', 'NEXT_PUBLIC_APP_URL']) {
    const value = (env[name] ?? '').trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (!isLoopback(url.hostname)) {
        reasons.push(`${name} is a public address (${url.host}): this environment is configured for a deployed site`);
      }
    } catch {
      reasons.push(`${name} cannot be parsed as a URL`);
    }
  }

  if (reasons.length > 0 || !target) return { ok: false, reasons };
  return { ok: true, target };
}

/**
 * Throws unless the environment describes a local development database.
 * Call it first, before a database client is created.
 */
export function assertLocalDatabase(scriptName: string, env: GuardEnv = process.env): LocalDatabaseTarget {
  const result = checkLocalDatabase(env);
  if (result.ok) return result.target;
  throw new Error(
    [
      `[${scriptName}] refusing to run: this script writes test data and works only against a local development database.`,
      ...result.reasons.map((reason) => `  - ${reason}`),
      'Nothing was read or written. There is no flag or variable that overrides this check.',
    ].join('\n'),
  );
}
