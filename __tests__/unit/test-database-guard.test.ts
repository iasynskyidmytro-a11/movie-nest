import { describe, it, expect } from "vitest";
import {
    checkTestDatabaseUrl,
    checkConnectedTestDatabase,
    testDatabaseRefusal,
    TEST_DATABASE_MARKER,
    TEST_USER_EMAIL_DOMAIN,
    type QueryRunner,
} from "@/lib/test-database-guard";

// Obviously fake credentials throughout (TESTING_STRATEGY.md).
const TEST    = "postgresql://postgres:not-a-real-password@127.0.0.1:55432/movienest_test";
const WORKING = "postgresql://postgres:not-a-real-password@localhost:5432/homemovienest";
const ENV     = { NODE_ENV: "test" };

const reasonsOf = (url: string | undefined, env = ENV as Record<string, string | undefined>, working: Array<string | undefined> = [WORKING]) => {
    const result = checkTestDatabaseUrl(url, env, working);
    return result.ok ? [] : result.reasons;
};

describe("checkTestDatabaseUrl - the connection string", () => {
    it("a separate local server and a database named *_test: accepted", () => {
        const result = checkTestDatabaseUrl(TEST, ENV, [WORKING]);

        expect(result).toEqual({ ok: true, target: { host: "127.0.0.1", port: "55432", database: "movienest_test" } });
    });

    it.each([undefined, "", "   "])("not set (%j): refused", (value) => {
        expect(reasonsOf(value)).toEqual(["TEST_DATABASE_URL is not set"]);
    });

    it("the app's own connection string: refused", () => {
        const reasons = reasonsOf(WORKING);

        expect(reasons.join("\n")).toMatch(/same connection string the app itself uses/);
    });

    it("another database on the app's own server: refused, even with 'test' in its name", () => {
        const reasons = reasonsOf("postgresql://postgres:not-a-real-password@127.0.0.1:5432/homemovienest_test");

        expect(reasons.join("\n")).toMatch(/PostgreSQL server the app itself uses \(port 5432\)/);
    });

    it("localhost, 127.0.0.1 and ::1 are one machine when servers are compared", () => {
        for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
            const reasons = reasonsOf(`postgresql://postgres:not-a-real-password@${host}:5432/movienest_test`);
            expect(reasons.join("\n"), host).toMatch(/PostgreSQL server the app itself uses/);
        }
    });

    it("the app's server is recognised through any of its connection strings (DATABASE_URL, DIRECT_URL, .env files)", () => {
        const direct = "postgresql://postgres:not-a-real-password@localhost:6543/homemovienest";

        expect(reasonsOf("postgresql://postgres:not-a-real-password@127.0.0.1:6543/movienest_test", ENV, [undefined, "", WORKING, direct]).join("\n"))
            .toMatch(/port 6543/);
    });

    it("a default port left out of either string still counts as 5432", () => {
        const reasons = reasonsOf(
            "postgresql://postgres:not-a-real-password@127.0.0.1/movienest_test",
            ENV,
            ["postgresql://postgres:not-a-real-password@localhost/homemovienest"],
        );

        expect(reasons.join("\n")).toMatch(/port 5432/);
    });

    it.each([
        "homemovienest",
        "movienest",
        "contest",          // "test" inside another word
        "latest_build",
        "testing",
    ])("database name %s does not say 'test': refused", (database) => {
        const reasons = reasonsOf(`postgresql://postgres:not-a-real-password@127.0.0.1:55432/${database}`);

        expect(reasons.join("\n")).toMatch(/does not say "test"/);
    });

    it.each(["movienest_test", "test", "test_sessions", "mn-test-1", "MovieNest_TEST"])(
        "database name %s: accepted",
        (database) => {
            expect(reasonsOf(`postgresql://postgres:not-a-real-password@127.0.0.1:55432/${database}`)).toEqual([]);
        },
    );

    it("a database on another machine: refused, whatever it is called", () => {
        const reasons = reasonsOf("postgresql://postgres:not-a-real-password@db.example.com:5432/movienest_test");

        expect(reasons.join("\n")).toMatch(/TEST_DATABASE_URL does not point at this computer/);
    });

    it("a local-looking string that redirects the connection elsewhere: refused", () => {
        const reasons = reasonsOf("postgresql://postgres:not-a-real-password@127.0.0.1:55432/movienest_test?host=db.example.com");

        expect(reasons.join("\n")).toMatch(/"host" parameter that overrides the host/);
    });

    it("NODE_ENV=production, a hosting platform, or a public site address: refused", () => {
        expect(reasonsOf(TEST, { NODE_ENV: "production" }).join("\n")).toMatch(/NODE_ENV is "production"/);
        expect(reasonsOf(TEST, { ...ENV, RAILWAY_ENVIRONMENT: "production" }).join("\n")).toMatch(/hosting platform/);
        expect(reasonsOf(TEST, { ...ENV, NEXTAUTH_URL: "https://movienest.example" }).join("\n")).toMatch(/public address/);
    });

    it("not a PostgreSQL string, or not a URL at all: refused", () => {
        expect(reasonsOf("mysql://root:not-a-real-password@127.0.0.1:3306/movienest_test").join("\n")).toMatch(/not a PostgreSQL connection string/);
        expect(reasonsOf("movienest_test").join("\n")).toMatch(/cannot be parsed as a URL/);
    });

    it("no refusal ever repeats the password", () => {
        const secret = "sup3r-s3cret-value";
        const urls = [
            `postgresql://postgres:${secret}@db.example.com:5432/movienest_test`,
            `postgresql://postgres:${secret}@127.0.0.1:5432/homemovienest`,
            `postgresql://postgres:${secret}@127.0.0.1:55432/movienest_test?host=db.example.com`,
        ];
        for (const url of urls) {
            const text = testDatabaseRefusal(reasonsOf(url, ENV, [url.replace("movienest_test", "x"), WORKING])).message;
            expect(text).not.toContain(secret);
        }
    });

    it("without any known working connection string the other rules still apply", () => {
        expect(reasonsOf(TEST, ENV, [])).toEqual([]);
        expect(reasonsOf("postgresql://postgres:not-a-real-password@127.0.0.1:55432/homemovienest", ENV, []).join("\n"))
            .toMatch(/does not say "test"/);
    });
});

// ── the database behind the connection ───────────────────────────────────────

type Shape = {
    name?: string;
    marker?: string | null;
    hasUsers?: boolean;
    hasMedia?: boolean;
    foreignUsers?: number;
    titles?: number;
    noIdentity?: boolean;
};

function fakeDatabase(shape: Shape): QueryRunner & { queries: string[] } {
    const queries: string[] = [];
    return {
        queries,
        async $queryRawUnsafe<T>(query: string): Promise<T> {
            queries.push(query);
            if (query.includes("current_database()")) {
                return (shape.noIdentity ? [] : [{ name: shape.name ?? "movienest_test", marker: shape.marker ?? null }]) as T;
            }
            if (query.includes("to_regclass")) {
                return [{ users: shape.hasUsers ?? true, media: shape.hasMedia ?? true }] as T;
            }
            if (query.includes('FROM "User"')) return [{ n: shape.foreignUsers ?? 0 }] as T;
            if (query.includes('FROM "MediaItem"')) return [{ n: shape.titles ?? 0 }] as T;
            throw new Error("unexpected query: " + query);
        },
    };
}

describe("checkConnectedTestDatabase - the database itself", () => {
    it("marked, named as expected, no foreign data: accepted", async () => {
        const db = fakeDatabase({ marker: TEST_DATABASE_MARKER });

        expect(await checkConnectedTestDatabase(db, "movienest_test")).toEqual([]);
    });

    it("a fresh, empty database (no tables yet) that carries the marker: accepted", async () => {
        const db = fakeDatabase({ marker: TEST_DATABASE_MARKER, hasUsers: false, hasMedia: false });

        expect(await checkConnectedTestDatabase(db, "movienest_test")).toEqual([]);
        expect(db.queries.some((q) => q.includes('FROM "User"'))).toBe(false);
    });

    it("no marker: refused - a name alone is not enough", async () => {
        const reasons = await checkConnectedTestDatabase(fakeDatabase({ marker: null }), "movienest_test");

        expect(reasons.join("\n")).toMatch(/not marked as a throwaway test database/);
        // The refusal says how a person marks one.
        expect(reasons.join("\n")).toContain(`COMMENT ON DATABASE "movienest_test" IS '${TEST_DATABASE_MARKER}'`);
    });

    it.each(["", "test", "movienest:disposable-test-database ", "MOVIENEST:DISPOSABLE-TEST-DATABASE"])(
        "a comment that is not exactly the marker (%j): refused",
        async (marker) => {
            const reasons = await checkConnectedTestDatabase(fakeDatabase({ marker }), "movienest_test");

            expect(reasons.join("\n")).toMatch(/not marked/);
        },
    );

    it("the connection landed in another database than the string named: refused", async () => {
        const reasons = await checkConnectedTestDatabase(
            fakeDatabase({ name: "homemovienest", marker: TEST_DATABASE_MARKER }),
            "movienest_test",
        );

        expect(reasons.join("\n")).toMatch(/connected to "homemovienest", not to "movienest_test"/);
    });

    it("a marked database that holds real-looking users: refused", async () => {
        const reasons = await checkConnectedTestDatabase(
            fakeDatabase({ marker: TEST_DATABASE_MARKER, foreignUsers: 5 }),
            "movienest_test",
        );

        expect(reasons.join("\n")).toMatch(/5 user\(s\) that are not test users/);
    });

    it("a marked database that holds a catalogue: refused", async () => {
        const reasons = await checkConnectedTestDatabase(
            fakeDatabase({ marker: TEST_DATABASE_MARKER, titles: 16984 }),
            "movienest_test",
        );

        expect(reasons.join("\n")).toMatch(/holds a catalogue \(16984 titles\)/);
    });

    it("every problem is reported at once", async () => {
        const reasons = await checkConnectedTestDatabase(
            fakeDatabase({ name: "homemovienest", marker: null, foreignUsers: 5, titles: 16984 }),
            "movienest_test",
        );

        expect(reasons).toHaveLength(4);
    });

    it("a database that does not say what it is: refused", async () => {
        expect(await checkConnectedTestDatabase(fakeDatabase({ noIdentity: true }), "movienest_test"))
            .toEqual(["the database did not say what it is"]);
    });

    it("the check only reads: every statement it sends is a SELECT", async () => {
        const db = fakeDatabase({ marker: TEST_DATABASE_MARKER });

        await checkConnectedTestDatabase(db, "movienest_test");

        expect(db.queries.length).toBeGreaterThanOrEqual(4);
        for (const query of db.queries) {
            expect(query.trim()).toMatch(/^SELECT /);
            expect(query).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE|COMMENT)\b/i);
        }
    });

    it("test users are told apart by their mail domain", async () => {
        const db = fakeDatabase({ marker: TEST_DATABASE_MARKER });

        await checkConnectedTestDatabase(db, "movienest_test");

        expect(db.queries.find((q) => q.includes('FROM "User"'))).toContain(`NOT LIKE '%@${TEST_USER_EMAIL_DOMAIN}'`);
    });
});

describe("testDatabaseRefusal", () => {
    it("lists the reasons and says there is no override", () => {
        const message = testDatabaseRefusal(["first reason", "second reason"]).message;

        expect(message).toContain("  - first reason");
        expect(message).toContain("  - second reason");
        expect(message).toMatch(/no flag or variable that overrides/);
    });
});
