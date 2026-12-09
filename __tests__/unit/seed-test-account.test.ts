import { describe, it, expect, vi, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Mock Prisma so importing the script doesn't try to instantiate a real
// client (the actual queries are never called in this test — only the
// guard function is exercised).
vi.mock('@/lib/prisma', () => ({
    prisma: {
        user:       { findUnique: vi.fn() },
        mediaItem:  { findMany:   vi.fn() },
        userMedia:  { findMany:   vi.fn(), createMany: vi.fn(), count: vi.fn() },
        $disconnect: vi.fn(),
    },
}));

import { assertSafeDatabaseUrl } from '@/scripts/seed-test-account';

// The script's top-level `dotenv` import fills process.env from the
// developer's real .env / .env.local. Every test therefore REPLACES the whole
// environment with its own, so no real connection string takes part and the
// result does not depend on the machine the suite runs on.
const ORIG_ENV = { ...process.env };
const LOCAL = 'postgresql://postgres:not-a-real-password@localhost:5432/movienest';
const useEnv = (env: Record<string, string>) => {
    process.env = { ...env };
};

afterEach(() => {
    process.env = { ...ORIG_ENV };
});

describe('assertSafeDatabaseUrl — refuses prod / non-local DATABASE_URL', () => {

    it('refuses when NODE_ENV is production (even with local DATABASE_URL)', () => {
        useEnv({ NODE_ENV: 'production', DATABASE_URL: LOCAL });

        expect(() => assertSafeDatabaseUrl()).toThrow(/NODE_ENV is "production"/);
    });

    it('refuses when DATABASE_URL is unset', () => {
        useEnv({ NODE_ENV: 'development' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/DATABASE_URL is not set/);
    });

    it('refuses prod-looking hostname (e.g. db.example.com)', () => {
        useEnv({ DATABASE_URL: 'postgresql://prod:secret@db.example.com:5432/movienest' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/DATABASE_URL does not point at this computer/);
    });

    it("refuses a host that merely starts with 'db'", () => {
        useEnv({ DATABASE_URL: 'postgresql://x:y@dbprod.internal:5432/m' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/does not point at this computer/);
    });

    it('masks the password before surfacing the rejected URL', () => {
        useEnv({ DATABASE_URL: 'postgresql://prod:supersecretpassword@db.example.com:5432/movienest' });

        try {
            assertSafeDatabaseUrl();
            expect.fail('should have thrown');
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            expect(msg).toContain('[seed-test-account] refusing to run');
            expect(msg).not.toContain('supersecretpassword');
            expect(msg).toContain(':***@');
        }
    });

    it.each([
        ['a LAN address', 'postgresql://postgres:not-a-real-password@192.168.0.4:5432/movienest'],
        ['a Railway private host', 'postgresql://postgres:not-a-real-password@postgres.railway.internal:5432/railway'],
        ['a hosted pooler', 'postgresql://postgres.ref:not-a-real-password@aws-0-eu.pooler.supabase.com:6543/postgres'],
    ])('refuses a remote address: %s', (_label, url) => {
        useEnv({ NODE_ENV: 'development', DATABASE_URL: url });

        expect(() => assertSafeDatabaseUrl()).toThrow(/does not point at this computer/);
    });

    it('refuses a hosting platform even when the URL looks local', () => {
        useEnv({ DATABASE_URL: LOCAL, RAILWAY_ENVIRONMENT_NAME: 'production' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/hosting platform/);
    });

    it('refuses a local-looking database when the app is configured with a public address', () => {
        useEnv({ DATABASE_URL: LOCAL, NEXTAUTH_URL: 'https://movienest.example.com' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/NEXTAUTH_URL is a public address/);
    });
});

// Regression tests for the check this script had until 2026-11-23. It looked
// for "@localhost" / "@db" as a pattern in the text of DATABASE_URL, so every
// URL below was ACCEPTED although its real host is remote or the setup is
// inconsistent.
describe('assertSafeDatabaseUrl — the old text-pattern check could be bypassed', () => {

    it('"@localhost" inside the password does not make a remote database local', () => {
        useEnv({ DATABASE_URL: 'postgresql://prod:x@localhost:5432@db.example.com:5432/movienest' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/does not point at this computer/);
    });

    it('"@127.0.0.1" inside the password does not either', () => {
        useEnv({ DATABASE_URL: 'postgresql://prod:x@127.0.0.1:5432@db.example.com:5432/movienest' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/does not point at this computer/);
    });

    it.each([
        ['options', 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest?options=@localhost:5432'],
        ['an invented parameter', 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest?x=@db/'],
        ['application_name', 'postgresql://prod:not-a-real-password@db.example.com/movienest?application_name=me@[::1]:1'],
    ])('"@localhost"-like text in the query string (%s) does not make a remote database local', (_label, url) => {
        useEnv({ DATABASE_URL: url });

        expect(() => assertSafeDatabaseUrl()).toThrow(/does not point at this computer/);
    });

    it.each(['host', 'hostaddr'])('refuses a local URL whose "%s" parameter sends the connection elsewhere', (param) => {
        useEnv({ DATABASE_URL: `${LOCAL}?${param}=db.example.com` });

        expect(() => assertSafeDatabaseUrl()).toThrow(/parameter that overrides the host/);
    });

    it('no longer accepts the Docker service name "db" (a production database is called that too)', () => {
        useEnv({ NODE_ENV: 'development', DATABASE_URL: 'postgresql://postgres:not-a-real-password@db:5432/movienest' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/does not point at this computer/);
    });

    it('checks DIRECT_URL as well: a remote DIRECT_URL is refused', () => {
        useEnv({ DATABASE_URL: LOCAL, DIRECT_URL: 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest' });

        expect(() => assertSafeDatabaseUrl()).toThrow(/DIRECT_URL does not point at this computer/);
    });

    it.each([
        ['another database', 'postgresql://postgres:not-a-real-password@localhost:5432/another'],
        ['another port', 'postgresql://postgres:not-a-real-password@localhost:6543/movienest'],
    ])('refuses DATABASE_URL and DIRECT_URL that disagree (%s)', (_label, direct) => {
        useEnv({ DATABASE_URL: LOCAL, DIRECT_URL: direct });

        expect(() => assertSafeDatabaseUrl()).toThrow(/DATABASE_URL and DIRECT_URL point at different databases/);
    });

    it('has no override', () => {
        useEnv({
            DATABASE_URL: 'postgresql://prod:not-a-real-password@db.example.com:5432/movienest',
            FORCE: '1', ALLOW_PRODUCTION: 'true', SKIP_DB_GUARD: '1',
        });

        expect(() => assertSafeDatabaseUrl()).toThrow(/refusing to run/);
    });
});

describe('assertSafeDatabaseUrl — accepts local / dev DATABASE_URL', () => {

    it('accepts localhost and reports where the rows would go', () => {
        useEnv({ NODE_ENV: 'development', DATABASE_URL: LOCAL });

        expect(assertSafeDatabaseUrl()).toEqual({ host: 'localhost', port: '5432', database: 'movienest' });
    });

    it('accepts 127.0.0.1', () => {
        useEnv({ NODE_ENV: 'development', DATABASE_URL: 'postgresql://postgres:not-a-real-password@127.0.0.1:5432/movienest' });

        expect(() => assertSafeDatabaseUrl()).not.toThrow();
    });

    it('accepts IPv6 loopback [::1]', () => {
        useEnv({ NODE_ENV: 'development', DATABASE_URL: 'postgresql://postgres:not-a-real-password@[::1]:5432/movienest' });

        expect(() => assertSafeDatabaseUrl()).not.toThrow();
    });

    it('accepts localhost with params after the path', () => {
        useEnv({ NODE_ENV: 'development', DATABASE_URL: `${LOCAL}?schema=public` });

        expect(() => assertSafeDatabaseUrl()).not.toThrow();
    });

    it('accepts matching DATABASE_URL and DIRECT_URL with local app URLs', () => {
        useEnv({
            NODE_ENV: 'development', DATABASE_URL: `${LOCAL}?schema=public`, DIRECT_URL: `${LOCAL}?schema=public`,
            NEXTAUTH_URL: 'http://localhost:3000', NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
        });

        expect(() => assertSafeDatabaseUrl()).not.toThrow();
    });
});

describe('scripts/seed-test-account.ts is wired to the guard', () => {
    const root = path.resolve(__dirname, '..', '..');
    const source = readFileSync(path.join(root, 'scripts', 'seed-test-account.ts'), 'utf8');
    const body = source.slice(source.indexOf('async function main()'));

    it('main() calls the guard before it parses arguments or queries anything', () => {
        const guard = body.indexOf('assertSafeDatabaseUrl()');
        expect(guard).toBeGreaterThan(-1);
        expect(guard).toBeLessThan(body.indexOf('parseArgs('));
        expect(guard).toBeLessThan(body.indexOf('prisma.'));
    });

    it('uses the shared guard, not a pattern of its own', () => {
        expect(source).toContain("assertLocalDatabase('seed-test-account')");
        expect(source).not.toMatch(/@\(localhost\|/);
    });

    // Runs the real script in a child process against an address that cannot
    // exist (`.invalid` never resolves) with "@localhost" hidden in the
    // password - the exact shape that passed the old check. Even a broken
    // guard could not reach a database; a working one must stop before any
    // connection.
    it('exits before any database access when a remote URL carries "@localhost" in its password', () => {
        const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
        const child = spawnSync(process.execPath, [tsx, 'scripts/seed-test-account.ts', '--email=nobody@example.test'], {
            cwd:      root,
            encoding: 'utf8',
            timeout:  60_000,
            env: {
                PATH:         process.env.PATH,
                SystemRoot:   process.env.SystemRoot,
                // Set explicitly so the script's own dotenv calls cannot fill them in.
                // VITEST is deliberately absent: with it the script skips main().
                NODE_ENV:     'development',
                DATABASE_URL: 'postgresql://prod:supersecret@localhost:5432@db.invalid:5432/movienest',
                DIRECT_URL:   '',
            },
        });
        const output = `${child.stdout}\n${child.stderr}`;
        expect(child.status).toBe(1);
        expect(output).toContain('[seed-test-account] refusing to run');
        expect(output).toContain('DATABASE_URL does not point at this computer');
        expect(output).not.toContain('supersecret');
        expect(output).not.toContain('user id:');
    }, 90_000);
});
