import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

// The seed scripts as they are really started - each in a process of its
// own, with a database address that must be refused. The rules of the guard
// and the place of its call in each script are checked without a process in
// `__tests__/unit/local-database-guard.test.ts` and
// `__tests__/unit/seed-test-account.test.ts`.

const root = path.resolve(__dirname, '..', '..');

describe('scripts/seed-user-library.ts is wired to the guard', () => {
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

describe('scripts/seed-test-account.ts is wired to the guard', () => {
    // Runs the real script in a child process against an address that cannot
    // exist (`.invalid` never resolves) with "@localhost" hidden in the
    // password - a shape that a mere search for "@localhost" accepts. Even a broken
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
