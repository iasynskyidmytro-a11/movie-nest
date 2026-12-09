import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertLocalDatabase, checkLocalDatabase, type GuardEnv } from '@/lib/local-database-guard';

// The guard is pure: every case hands it its own environment, so nothing here
// reads the real .env or opens a database connection.

const LOCAL = 'postgresql://postgres:not-a-real-password@localhost:5432/movienest?schema=public';
const localEnv = (extra: GuardEnv = {}): GuardEnv => ({
    NODE_ENV:     'development',
    DATABASE_URL: LOCAL,
    DIRECT_URL:   LOCAL,
    ...extra,
});
const reasonsOf = (env: GuardEnv): string[] => {
    const result = checkLocalDatabase(env);
    return result.ok ? [] : result.reasons;
};

describe('checkLocalDatabase — allows a local development database', () => {
    it('accepts localhost and reports the target without the password', () => {
        const result = checkLocalDatabase(localEnv());
        expect(result).toEqual({ ok: true, target: { host: 'localhost', port: '5432', database: 'movienest' } });
        expect(JSON.stringify(result)).not.toContain('not-a-real-password');
    });

    it.each([
        ['127.0.0.1', 'postgresql://postgres:not-a-real-password@127.0.0.1:5432/movienest'],
        ['IPv6 loopback', 'postgresql://postgres:not-a-real-password@[::1]:5432/movienest'],
        ['upper-case host', 'postgresql://postgres:not-a-real-password@LOCALHOST:5432/movienest'],
        ['the short scheme', 'postgres://postgres:not-a-real-password@localhost:5432/movienest'],
    ])('accepts %s', (_label, url) => {
        expect(checkLocalDatabase({ DATABASE_URL: url }).ok).toBe(true);
    });

    it('accepts an environment where NODE_ENV and DIRECT_URL are not set at all', () => {
        expect(checkLocalDatabase({ DATABASE_URL: LOCAL }).ok).toBe(true);
    });

    it('treats localhost and 127.0.0.1 as the same machine across the two URLs', () => {
        const env = localEnv({ DIRECT_URL: 'postgresql://postgres:not-a-real-password@127.0.0.1:5432/movienest' });
        expect(checkLocalDatabase(env).ok).toBe(true);
    });

    it('accepts local app URLs', () => {
        const env = localEnv({ NEXTAUTH_URL: 'http://localhost:3000', NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000' });
        expect(checkLocalDatabase(env).ok).toBe(true);
    });

    it('defaults the port to 5432 when the URL has none', () => {
        const result = checkLocalDatabase({ DATABASE_URL: 'postgresql://postgres:not-a-real-password@localhost/movienest' });
        expect(result).toEqual({ ok: true, target: { host: 'localhost', port: '5432', database: 'movienest' } });
    });
});

describe('checkLocalDatabase — refuses production and anything doubtful', () => {
    it('refuses NODE_ENV=production even when the database is local', () => {
        expect(reasonsOf(localEnv({ NODE_ENV: 'production' }))).toEqual(['NODE_ENV is "production"']);
    });

    it('does not rely on NODE_ENV: a remote database is refused in development too', () => {
        const env = localEnv({ DATABASE_URL: 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest', DIRECT_URL: undefined });
        expect(reasonsOf(env).join('\n')).toMatch(/DATABASE_URL does not point at this computer/);
    });

    it.each([
        ['a Railway private host', 'postgresql://postgres:not-a-real-password@postgres.railway.internal:5432/railway'],
        ['a Supabase pooler', 'postgresql://postgres.ref:not-a-real-password@aws-0-eu.pooler.supabase.com:6543/postgres'],
        ['a LAN address', 'postgresql://postgres:not-a-real-password@192.168.0.4:5432/movienest'],
        ['the docker service name "db"', 'postgresql://postgres:not-a-real-password@db:5432/movienest'],
        ['the docker service name "postgres"', 'postgresql://postgres:not-a-real-password@postgres:5432/movienest'],
        ['a host that only starts with localhost', 'postgresql://postgres:not-a-real-password@localhost.example.com:5432/movienest'],
    ])('refuses %s', (_label, url) => {
        expect(reasonsOf({ DATABASE_URL: url }).join('\n')).toMatch(/does not point at this computer/);
    });

    it.each([
        ['"@localhost" inside the password', 'postgresql://prod:secret@localhost:5432@db.example.com:5432/movienest'],
        ['"@localhost" inside the query string', 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest?options=@localhost:5432'],
    ])('is not fooled by %s', (_label, url) => {
        expect(reasonsOf({ DATABASE_URL: url }).join('\n')).toMatch(/does not point at this computer/);
    });

    it.each(['host', 'hostaddr'])('refuses a local URL whose "%s" parameter redirects the connection', (param) => {
        const env = { DATABASE_URL: `postgresql://postgres:not-a-real-password@localhost:5432/movienest?${param}=db.example.com` };
        expect(reasonsOf(env).join('\n')).toMatch(new RegExp(`"${param}" parameter that overrides the host`));
    });

    it.each([
        ['unset', undefined, /DATABASE_URL is not set/],
        ['empty', '   ', /DATABASE_URL is not set/],
        ['not a URL', 'localhost:5432/movienest?x', /DATABASE_URL (cannot be parsed|is not a PostgreSQL)/],
        ['a SQLite file', 'file:./dev.db', /DATABASE_URL is not a PostgreSQL connection string/],
        ['a URL without a database name', 'postgresql://postgres:not-a-real-password@localhost:5432', /DATABASE_URL names no database/],
    ])('refuses DATABASE_URL that is %s', (_label, value, expected) => {
        expect(reasonsOf({ DATABASE_URL: value }).join('\n')).toMatch(expected);
    });

    it.each([
        ['RAILWAY_ENVIRONMENT_NAME', 'production'],
        ['RAILWAY_PROJECT_ID', 'abc'],
        ['VERCEL', '1'],
        ['FLY_APP_NAME', 'movienest'],
        ['KUBERNETES_SERVICE_HOST', '10.0.0.1'],
    ])('refuses a local-looking setup on a hosting platform (%s)', (name, value) => {
        const joined = reasonsOf(localEnv({ [name]: value })).join('\n');
        expect(joined).toMatch(/hosting platform/);
        expect(joined).toContain(name);
    });

    it('refuses when DIRECT_URL points somewhere else than DATABASE_URL (half-switched configuration)', () => {
        const remote = reasonsOf(localEnv({ DIRECT_URL: 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest' }));
        expect(remote.join('\n')).toMatch(/DIRECT_URL does not point at this computer/);

        const otherDatabase = reasonsOf(localEnv({ DIRECT_URL: 'postgresql://postgres:not-a-real-password@localhost:5432/another' }));
        expect(otherDatabase).toEqual(['DATABASE_URL and DIRECT_URL point at different databases']);

        const otherPort = reasonsOf(localEnv({ DIRECT_URL: 'postgresql://postgres:not-a-real-password@localhost:6543/movienest' }));
        expect(otherPort).toEqual(['DATABASE_URL and DIRECT_URL point at different databases']);
    });

    it.each(['NEXTAUTH_URL', 'NEXT_PUBLIC_APP_URL'])(
        'refuses a local-looking database when %s is a public address (a tunnel to production looks local)',
        (name) => {
            const joined = reasonsOf(localEnv({ [name]: 'https://movienest.example.com' })).join('\n');
            expect(joined).toMatch(new RegExp(`${name} is a public address \\(movienest\\.example\\.com\\)`));
        },
    );

    it('reports every reason at once, not only the first', () => {
        const reasons = reasonsOf({
            NODE_ENV:            'production',
            RAILWAY_SERVICE_ID:  'x',
            DATABASE_URL:        'postgresql://prod:not-a-real-password@db.example.com:5432/movienest',
            NEXT_PUBLIC_APP_URL: 'https://movienest.example.com',
        });
        expect(reasons).toHaveLength(4);
    });
});

describe('assertLocalDatabase', () => {
    const ORIG_ENV = { ...process.env };
    afterEach(() => {
        process.env = { ...ORIG_ENV };
    });

    it('returns the target for a local database', () => {
        expect(assertLocalDatabase('seed-user-library', localEnv())).toEqual({ host: 'localhost', port: '5432', database: 'movienest' });
    });

    it('throws a message that names the script, lists the reasons and hides the password', () => {
        const env = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://prod:supersecretpassword@db.example.com:5432/movienest' };
        let message = '';
        try {
            assertLocalDatabase('seed-user-library', env);
            expect.fail('should have thrown');
        } catch (e) {
            message = e instanceof Error ? e.message : String(e);
        }
        expect(message).toContain('[seed-user-library] refusing to run');
        expect(message).toContain('NODE_ENV is "production"');
        expect(message).toContain('postgresql://prod:***@db.example.com:5432/movienest');
        expect(message).not.toContain('supersecretpassword');
        expect(message).toContain('Nothing was read or written');
    });

    it('never echoes a value that cannot be parsed (it may be a password)', () => {
        expect(() => assertLocalDatabase('x', { DATABASE_URL: 'supersecretpassword with spaces' })).toThrow(/cannot be parsed/);
        try {
            assertLocalDatabase('x', { DATABASE_URL: 'supersecretpassword with spaces' });
        } catch (e) {
            expect(e instanceof Error ? e.message : String(e)).not.toContain('supersecretpassword');
        }
    });

    it('has no override: no flag-like variable makes a production database acceptable', () => {
        const env: GuardEnv = {
            DATABASE_URL: 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest',
            FORCE: '1', ALLOW_PRODUCTION: 'true', SKIP_DB_GUARD: '1', SEED_ALLOW_REMOTE: 'yes', I_KNOW_WHAT_I_AM_DOING: '1',
        };
        expect(() => assertLocalDatabase('seed-user-library', env)).toThrow(/refusing to run/);
    });

    it('reads process.env when no environment is passed', () => {
        process.env = { DATABASE_URL: 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest' };
        expect(() => assertLocalDatabase('seed-user-library')).toThrow(/does not point at this computer/);
        process.env = { DATABASE_URL: LOCAL };
        expect(assertLocalDatabase('seed-user-library').database).toBe('movienest');
    });
});

describe('scripts/seed-user-library.ts is wired to the guard', () => {
    const root = path.resolve(__dirname, '..', '..');
    const source = readFileSync(path.join(root, 'scripts', 'seed-user-library.ts'), 'utf8');

    it('calls the guard before it reads its arguments or creates a database client', () => {
        const guard = source.indexOf("assertLocalDatabase('seed-user-library')");
        expect(guard).toBeGreaterThan(-1);
        expect(guard).toBeLessThan(source.indexOf('process.argv'));
        expect(guard).toBeLessThan(source.indexOf('new PrismaClient('));
    });

    it('inserts only behind --commit', () => {
        const previewReturn = source.indexOf('if (!commit)');
        expect(previewReturn).toBeGreaterThan(-1);
        expect(previewReturn).toBeLessThan(source.indexOf('createMany'));
    });

    // Runs the real script in a child process against an address that cannot
    // exist (`.invalid` never resolves), so even a broken guard could not
    // reach a database. A working guard must stop it before any connection.
    it('exits before any database access when the database is not local', () => {
        const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
        const child = spawnSync(process.execPath, [tsx, 'scripts/seed-user-library.ts', 'nobody@example.test', '--commit'], {
            cwd:      root,
            encoding: 'utf8',
            timeout:  60_000,
            env: {
                PATH:         process.env.PATH,
                SystemRoot:   process.env.SystemRoot,
                // Set explicitly so the script's own dotenv calls cannot fill them in.
                NODE_ENV:     'development',
                DATABASE_URL: 'postgresql://prod:supersecretpassword@db.invalid:5432/movienest',
                DIRECT_URL:   '',
            },
        });
        const output = `${child.stdout}\n${child.stderr}`;
        expect(child.status).toBe(1);
        expect(output).toContain('[seed-user-library] refusing to run');
        expect(output).toContain('DATABASE_URL does not point at this computer');
        expect(output).not.toContain('supersecretpassword');
        expect(output).not.toContain('Target database');
    }, 90_000);
});
