import { defineConfig } from "vitest/config";
import path from "path";

// Three groups of tests, each a Vitest project. A test belongs to the group
// of its folder:
//   fast           - unit, component and route tests with replaced
//                    dependencies: `npm test`
//   infrastructure - real sockets, SMTP, TLS and child processes:
//                    `npm run test:infra`
//   postgres       - a real PostgreSQL: `npm run test:postgres`. Refuses to
//                    start without TEST_DATABASE_URL - a skipped test would
//                    look like a passed one.
// `npm run test:all` runs the three together. A component test names its
// environment itself (`@vitest-environment jsdom` in its first lines).
//
// No React plugin: Vite compiles TSX by itself, with the JSX runtime that
// `tsconfig.json` names (`jsx: react-jsx`). (Originally `@vitejs/plugin-react`
// was loaded here; the tests pass the same without it - removed 2026-12-18.)
export default defineConfig({
    resolve: {
        alias: {
            "@": path.resolve(__dirname, "."),
        },
    },
    test: {
        environment: "node",
        globals:     true,
        projects: [
            {
                extends: true,
                test: {
                    name:    "fast",
                    include: ["__tests__/{unit,integration,components}/**/*.test.{ts,tsx}"],
                },
            },
            {
                extends: true,
                test: {
                    name:    "infrastructure",
                    include: ["__tests__/infrastructure/**/*.test.ts"],
                },
            },
            {
                extends: true,
                test: {
                    name:        "postgres",
                    include:     ["__tests__/postgres/**/*.test.ts"],
                    globalSetup: ["__tests__/postgres/require-test-database.ts"],
                    // One file after another, after the other groups: the
                    // files share one database - its users, its catalogue,
                    // its migrations - and a file removes what it finds of
                    // them, also what another file would still be using.
                    fileParallelism: false,
                    sequence:        { groupOrder: 1 },
                },
            },
        ],
    },
});
