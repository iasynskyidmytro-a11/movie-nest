import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import { SettingError } from "@/lib/setting-error";

// The settings of the request limiter (`lib/env.ts`): which store, and the
// secret its keys are made with. The rules are those of the production
// launch: nothing is chosen silently there, the counters must be shared by
// all instances and survive a restart, and a wrong setting must be found
// when the server starts - not during a build.

const SECRET          = "a-key-secret-of-at-least-32-characters!";
const NEXTAUTH_SECRET = "another-secret-used-for-the-session-tokens";

type Env = typeof import("@/lib/env");
type Vars = Record<string, string | undefined>;

/** `lib/env.ts` checks other variables when it is loaded; give it those, and nothing about the limiter. */
async function loadEnv(vars: Vars = {}): Promise<Env> {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:1/none");
    vi.stubEnv("NEXTAUTH_SECRET", NEXTAUTH_SECRET);
    for (const name of ["RATE_LIMIT_STORE", "RATE_LIMIT_KEY_SECRET", "MAIL_DAILY_LIMIT"]) vi.stubEnv(name, undefined as unknown as string);
    for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value as string);
    return import("@/lib/env");
}

let warned: MockInstance<typeof console.warn>;
beforeEach(() => { warned = vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { warned.mockRestore(); vi.unstubAllEnvs(); });

describe("limiter settings - production", () => {
    const production = (vars: Vars): Vars => ({ NODE_ENV: "production", NEXTAUTH_SECRET, ...vars });

    it("postgres with a secret: accepted", async () => {
        const { readRateLimitConfig } = await loadEnv();

        expect(readRateLimitConfig(production({ RATE_LIMIT_STORE: "postgres", RATE_LIMIT_KEY_SECRET: SECRET })))
            .toEqual({ store: "postgres", keySecret: SECRET });
    });

    it("no RATE_LIMIT_STORE: refused - memory is never chosen silently", async () => {
        const { readRateLimitConfig } = await loadEnv();

        expect(() => readRateLimitConfig(production({ RATE_LIMIT_KEY_SECRET: SECRET })))
            .toThrow('[env] RATE_LIMIT_STORE must be "postgres" in production (it is not set)');
        expect(() => readRateLimitConfig(production({ RATE_LIMIT_STORE: "  ", RATE_LIMIT_KEY_SECRET: SECRET })))
            .toThrow("it is not set");
    });

    it.each(["memory", "redis", "postgresql", "POSTGRES", "FAKE_SECRET"])("RATE_LIMIT_STORE=%s: refused, and the message does not repeat it", async (store) => {
        const { readRateLimitConfig } = await loadEnv();

        expect(() => readRateLimitConfig(production({ RATE_LIMIT_STORE: store, RATE_LIMIT_KEY_SECRET: SECRET })))
            .toThrow(new SettingError('[env] RATE_LIMIT_STORE must be "postgres" in production (it has another value). The limits are then shared by all instances and survive a restart.'));
    });

    it("postgres without the secret: refused, naming the variable", async () => {
        const { readRateLimitConfig } = await loadEnv();

        expect(() => readRateLimitConfig(production({ RATE_LIMIT_STORE: "postgres" })))
            .toThrow("[env] Missing required env var: RATE_LIMIT_KEY_SECRET");
        expect(() => readRateLimitConfig(production({ RATE_LIMIT_STORE: "postgres", RATE_LIMIT_KEY_SECRET: "" })))
            .toThrow("RATE_LIMIT_KEY_SECRET");
    });

    it("a secret shorter than 32 characters: refused - and the message does not print it", async () => {
        const { readRateLimitConfig } = await loadEnv();
        const short = "only-31-characters-long-xxxxxxx";
        expect(short).toHaveLength(31);

        const error = (() => { try { readRateLimitConfig(production({ RATE_LIMIT_STORE: "postgres", RATE_LIMIT_KEY_SECRET: short })); return undefined; } catch (e) { return e as Error; } })();

        expect(error?.message).toBe("[env] RATE_LIMIT_KEY_SECRET is too short: at least 32 characters are required");
        expect(error?.message).not.toContain(short);
    });

    it("the same value as NEXTAUTH_SECRET: refused - the limiter has a secret of its own", async () => {
        const { readRateLimitConfig } = await loadEnv();

        const error = (() => { try { readRateLimitConfig(production({ RATE_LIMIT_STORE: "postgres", RATE_LIMIT_KEY_SECRET: NEXTAUTH_SECRET })); return undefined; } catch (e) { return e as Error; } })();

        expect(error?.message).toBe("[env] RATE_LIMIT_KEY_SECRET must not be the same value as NEXTAUTH_SECRET");
        expect(error?.message).not.toContain(NEXTAUTH_SECRET);
    });
});

describe("limiter settings - development and tests", () => {
    it("nothing set: the memory store, and a secret the process makes up for itself", async () => {
        const { readRateLimitConfig } = await loadEnv();

        expect(readRateLimitConfig({ NODE_ENV: "development" })).toEqual({ store: "memory", keySecret: null });
        expect(readRateLimitConfig({ NODE_ENV: "test" })).toEqual({ store: "memory", keySecret: null });
        expect(readRateLimitConfig({})).toEqual({ store: "memory", keySecret: null });
    });

    it("memory named explicitly (as in .env.example): the same", async () => {
        const { readRateLimitConfig } = await loadEnv();

        expect(readRateLimitConfig({ NODE_ENV: "development", RATE_LIMIT_STORE: "memory" }).store).toBe("memory");
    });

    it("memory with a secret: the secret is used, and checked like any other", async () => {
        const { readRateLimitConfig } = await loadEnv();

        expect(readRateLimitConfig({ RATE_LIMIT_STORE: "memory", RATE_LIMIT_KEY_SECRET: SECRET }).keySecret).toBe(SECRET);
        expect(() => readRateLimitConfig({ RATE_LIMIT_STORE: "memory", RATE_LIMIT_KEY_SECRET: "short" })).toThrow("too short");
    });

    it("postgres may be chosen here too - with the secret, never without", async () => {
        const { readRateLimitConfig } = await loadEnv();

        expect(readRateLimitConfig({ NODE_ENV: "development", RATE_LIMIT_STORE: "postgres", RATE_LIMIT_KEY_SECRET: SECRET }).store).toBe("postgres");
        expect(() => readRateLimitConfig({ NODE_ENV: "development", RATE_LIMIT_STORE: "postgres" }))
            .toThrow("[env] Missing required env var: RATE_LIMIT_KEY_SECRET");
    });

    it.each(["sqlite", "redis"])("an unknown store (%s - 'redis' was one until 2026-12-18) is refused, with the allowed ones named", async (store) => {
        const { readRateLimitConfig } = await loadEnv();

        expect(() => readRateLimitConfig({ RATE_LIMIT_STORE: store, REDIS_URL: "redis://localhost:6379" }))
            .toThrow(new SettingError('[env] Invalid RATE_LIMIT_STORE. Allowed values: "memory", "postgres".'));
    });
});

describe("limiter settings - when they are read", () => {
    it("NOT when the module is loaded: a build loads it with NODE_ENV=production and without the server's settings", async () => {
        // Exactly what `next build` does to every route file.
        const env = await loadEnv({
            NODE_ENV: "production", NEXTAUTH_URL: "https://example.test", NEXT_PUBLIC_APP_URL: "https://example.test",
            GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "x",
            SMTP_HOST: "x", SMTP_PORT: "1", SMTP_USER: "x", SMTP_PASS: "x", FROM_EMAIL: "x@example.test",
        });

        // Loading did not throw although neither limiter variable is set...
        expect(typeof env.rateLimitConfig).toBe("function");
        // ...asking does - which is what the start of the server does.
        expect(() => env.rateLimitConfig()).toThrow('RATE_LIMIT_STORE must be "postgres" in production');
    });

    it("rateLimitConfig reads the process's variables once and keeps the answer", async () => {
        const env = await loadEnv({ NODE_ENV: "development", RATE_LIMIT_STORE: "memory" });

        const first = env.rateLimitConfig();
        vi.stubEnv("RATE_LIMIT_STORE", "postgres");
        expect(env.rateLimitConfig()).toBe(first);
        expect(first.store).toBe("memory");
    });
});

describe("the limit on emails for the whole site - MAIL_DAILY_LIMIT", () => {
    it.each([["0", 0], ["200", 200], [" 200 ", 200]])("%j is %i", async (value, limit) => {
        const { readMailDailyLimit } = await loadEnv();

        expect(readMailDailyLimit({ NODE_ENV: "production", MAIL_DAILY_LIMIT: value })).toBe(limit);
    });

    it.each([undefined, "", "  "])("%j in production: refused, naming the variable - an empty value is not the 0 that stops all mail", async (value) => {
        const { readMailDailyLimit } = await loadEnv();

        expect(() => readMailDailyLimit({ NODE_ENV: "production", MAIL_DAILY_LIMIT: value })).toThrow("[env] Missing required env var in production: MAIL_DAILY_LIMIT");
        expect(readMailDailyLimit({ NODE_ENV: "development", MAIL_DAILY_LIMIT: value })).toBe(100);
    });

    it.each(["-1", "1.5", "1e3", "200 a day", "off", "1000000", "FAKE_SECRET"])("%j: refused everywhere, and the message does not repeat it", async (value) => {
        const { readMailDailyLimit } = await loadEnv();

        for (const NODE_ENV of ["production", "development"]) {
            expect(() => readMailDailyLimit({ NODE_ENV, MAIL_DAILY_LIMIT: value })).toThrow(new SettingError("[env] Invalid MAIL_DAILY_LIMIT. A whole number from 0 to 999999 is expected."));
        }
    });
});
