// Runs once before the PostgreSQL group (`vitest.config.ts`, project
// "postgres"). Without a test database the group does not start: tests that
// are skipped would look like tests that passed.
//
// This only asks whether an address was given. Whether that database may be
// used at all is decided, as before, by `lib/test-database-guard.ts` in each
// test file.
export default function requireTestDatabase(): void {
    if (process.env.TEST_DATABASE_URL) return;
    throw new Error(
        "The PostgreSQL tests need TEST_DATABASE_URL - the address of a throwaway test database. "
        + "They are not skipped without it. How to set one up: docs/agent-operations/TESTING_STRATEGY.md "
        + '("Tests against a real PostgreSQL"). To run the tests that need no database: npm test.',
    );
}
