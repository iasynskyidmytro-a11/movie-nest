import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";

// The settings that say whose word about a caller's network address is
// believed (`readClientIpConfig` in `lib/env.ts`). Production must choose
// explicitly; a setting of another mode than the chosen one is an error (it
// would only look as if it were in force); no message prints a secret.

const NEXTAUTH_SECRET = "the-secret-used-for-the-session-tokens-0123";
const LIMITER_SECRET  = "the-secret-of-the-request-limiter-0123456789";
const SECRET          = "entry-secret-of-the-test-0123456789-abcdefghij";
const PREVIOUS        = "the-secret-that-was-valid-before-0123456789-zz";

type Env = typeof import("@/lib/env");
type Vars = Record<string, string | undefined>;

async function loadEnv(): Promise<Env> {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:1/none");
    vi.stubEnv("NEXTAUTH_SECRET", NEXTAUTH_SECRET);
    return import("@/lib/env");
}

const production = (vars: Vars): Vars => ({ NODE_ENV: "production", NEXTAUTH_SECRET, RATE_LIMIT_KEY_SECRET: LIMITER_SECRET, ...vars });
const messageOf = (run: () => unknown) => { try { run(); return null; } catch (e) { return (e as Error).message; } };

let warned: MockInstance<typeof console.warn>;
beforeEach(() => { warned = vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { warned.mockRestore(); vi.unstubAllEnvs(); });

describe("client address settings - production chooses explicitly", () => {
    it("CLIENT_IP_TRUST not set: refused - nothing is assumed", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(() => readClientIpConfig(production({}))).toThrow('[env] CLIENT_IP_TRUST must be set in production: "none", "proxy-address" or "entry-secret"');
        expect(() => readClientIpConfig(production({ CLIENT_IP_TRUST: "   " }))).toThrow("CLIENT_IP_TRUST must be set in production");
    });

    it.each(["private", "railway", "x-forwarded-for", "true", "NONE", "proxy", "FAKE_SECRET"])("CLIENT_IP_TRUST=%s is not a mode, and the message does not repeat it", async (value) => {
        const { readClientIpConfig } = await loadEnv();

        expect(messageOf(() => readClientIpConfig(production({ CLIENT_IP_TRUST: value }))))
            .toBe('[env] Invalid CLIENT_IP_TRUST. Allowed values: "none", "proxy-address", "entry-secret".');
    });

    it("none, named explicitly, is accepted (the connection is the caller)", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(readClientIpConfig(production({ CLIENT_IP_TRUST: "none" }))).toEqual({ trust: "none" });
    });

    it("outside production the default is none", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(readClientIpConfig({ NODE_ENV: "development" })).toEqual({ trust: "none" });
        expect(readClientIpConfig({ NODE_ENV: "test" })).toEqual({ trust: "none" });
        expect(readClientIpConfig({})).toEqual({ trust: "none" });
    });
});

describe("client address settings - proxy-address", () => {
    const base = { CLIENT_IP_TRUST: "proxy-address", TRUSTED_PROXY_ADDRESSES: "10.0.0.5, 192.0.2.0/28 ,fd00:aa::/64", TRUSTED_PROXY_HEADER: "X-Real-IP" };

    it("the listed addresses and the one header", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(readClientIpConfig(production(base))).toEqual({
            trust: "proxy-address", proxies: ["10.0.0.5", "192.0.2.0/28", "fd00:aa::/64"], header: "x-real-ip",
        });
        expect(readClientIpConfig(production({ ...base, TRUSTED_PROXY_HEADER: "x-movienest-client-ip" })).trust).toBe("proxy-address");
    });

    it("no addresses, or none after the commas: refused - there is no 'all private addresses'", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(() => readClientIpConfig(production({ ...base, TRUSTED_PROXY_ADDRESSES: undefined }))).toThrow("[env] Missing required env var: TRUSTED_PROXY_ADDRESSES");
        expect(() => readClientIpConfig(production({ ...base, TRUSTED_PROXY_ADDRESSES: " , , " }))).toThrow("TRUSTED_PROXY_ADDRESSES must list 1 to 64 addresses");
        expect(() => readClientIpConfig(production({ ...base, TRUSTED_PROXY_ADDRESSES: Array(65).fill("10.0.0.1").join(",") }))).toThrow("TRUSTED_PROXY_ADDRESSES must list 1 to 64 addresses");
    });

    it("no header, or one that is not allowed: refused - x-forwarded-for cannot be chosen", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(() => readClientIpConfig(production({ ...base, TRUSTED_PROXY_HEADER: undefined }))).toThrow("[env] Missing required env var: TRUSTED_PROXY_HEADER");
        for (const header of ["x-forwarded-for", "forwarded", "cf-connecting-ip", "x-movienest-peer-address", "x-movienest-entry-secret", "fake-secret"]) {
            expect(messageOf(() => readClientIpConfig(production({ ...base, TRUSTED_PROXY_HEADER: header }))))
                .toBe('[env] Invalid TRUSTED_PROXY_HEADER. Allowed values: "x-real-ip", "x-movienest-client-ip".');
        }
    });

    it("a secret of the other mode next to it is an error", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(() => readClientIpConfig(production({ ...base, TRUSTED_ENTRY_SECRET: SECRET })))
            .toThrow('[env] TRUSTED_ENTRY_SECRET is set, but CLIENT_IP_TRUST is "proxy-address"');
    });
});

describe("client address settings - entry-secret", () => {
    const base = { CLIENT_IP_TRUST: "entry-secret", TRUSTED_ENTRY_SECRET: SECRET };

    it("the secret; with the previous one while it is being changed", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(readClientIpConfig(production(base))).toEqual({ trust: "entry-secret", secrets: [SECRET] });
        expect(readClientIpConfig(production({ ...base, TRUSTED_ENTRY_SECRET_PREVIOUS: PREVIOUS }))).toEqual({ trust: "entry-secret", secrets: [SECRET, PREVIOUS] });
    });

    it("no secret: refused", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(() => readClientIpConfig(production({ CLIENT_IP_TRUST: "entry-secret" }))).toThrow("[env] Missing required env var: TRUSTED_ENTRY_SECRET");
        expect(() => readClientIpConfig(production({ CLIENT_IP_TRUST: "entry-secret", TRUSTED_ENTRY_SECRET: "" }))).toThrow("TRUSTED_ENTRY_SECRET");
    });

    it.each([
        ["shorter than 32 characters",              "only-31-characters-long-xxxxxxx",                    "TRUSTED_ENTRY_SECRET is too short: at least 32 characters are required"],
        ["with a comma (it would read as two)",     "entry-secret,with-a-comma-0123456789-0123456789",    "TRUSTED_ENTRY_SECRET must not contain spaces or commas"],
        ["with a space",                            "entry secret with spaces 0123456789 0123456789",     "TRUSTED_ENTRY_SECRET must not contain spaces or commas"],
        ["equal to NEXTAUTH_SECRET",                NEXTAUTH_SECRET,                                      "TRUSTED_ENTRY_SECRET must not be the same value as NEXTAUTH_SECRET or RATE_LIMIT_KEY_SECRET"],
        ["equal to RATE_LIMIT_KEY_SECRET",          LIMITER_SECRET,                                       "TRUSTED_ENTRY_SECRET must not be the same value as NEXTAUTH_SECRET or RATE_LIMIT_KEY_SECRET"],
    ])("a secret %s is refused - and the message does not print it", async (_what, secret, expected) => {
        const { readClientIpConfig } = await loadEnv();

        const message = messageOf(() => readClientIpConfig(production({ ...base, TRUSTED_ENTRY_SECRET: secret })));
        expect(message).toBe(`[env] ${expected}`);
        expect(message).not.toContain(secret);
    });

    it("the previous secret follows the same rules, and is not the current one again", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(messageOf(() => readClientIpConfig(production({ ...base, TRUSTED_ENTRY_SECRET_PREVIOUS: SECRET }))))
            .toBe("[env] TRUSTED_ENTRY_SECRET_PREVIOUS must not be the same value as TRUSTED_ENTRY_SECRET");
        expect(messageOf(() => readClientIpConfig(production({ ...base, TRUSTED_ENTRY_SECRET_PREVIOUS: "too-short" }))))
            .toBe("[env] TRUSTED_ENTRY_SECRET_PREVIOUS is too short: at least 32 characters are required");
        expect(messageOf(() => readClientIpConfig(production({ ...base, TRUSTED_ENTRY_SECRET_PREVIOUS: NEXTAUTH_SECRET })))).not.toContain(NEXTAUTH_SECRET);
    });

    it("proxy settings next to it are an error", async () => {
        const { readClientIpConfig } = await loadEnv();

        expect(() => readClientIpConfig(production({ ...base, TRUSTED_PROXY_ADDRESSES: "10.0.0.5", TRUSTED_PROXY_HEADER: "x-real-ip" })))
            .toThrow('[env] TRUSTED_PROXY_ADDRESSES and TRUSTED_PROXY_HEADER are set, but CLIENT_IP_TRUST is "entry-secret"');
    });
});

describe("client address settings - a setting of another mode is never silently ignored", () => {
    it("none with anything else set: refused, naming what is set and not its value", async () => {
        const { readClientIpConfig } = await loadEnv();

        const message = messageOf(() => readClientIpConfig({ NODE_ENV: "development", TRUSTED_ENTRY_SECRET: SECRET, TRUSTED_PROXY_ADDRESSES: "10.0.0.5" }));
        expect(message).toContain('TRUSTED_PROXY_ADDRESSES and TRUSTED_ENTRY_SECRET are set, but CLIENT_IP_TRUST is "none"');
        expect(message).not.toContain(SECRET);
    });
});

describe("client address settings - when they are read", () => {
    it("NOT when the module is loaded: a build loads it with NODE_ENV=production and without the server's settings", async () => {
        vi.resetModules();
        vi.unstubAllEnvs();
        for (const [name, value] of Object.entries({
            NODE_ENV: "production", DATABASE_URL: "postgresql://user:password@127.0.0.1:1/none", NEXTAUTH_SECRET,
            NEXTAUTH_URL: "https://example.test", NEXT_PUBLIC_APP_URL: "https://example.test", GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "x",
            SMTP_HOST: "x", SMTP_PORT: "1", SMTP_USER: "x", SMTP_PASS: "x", FROM_EMAIL: "x@example.test",
        })) vi.stubEnv(name, value);
        vi.stubEnv("CLIENT_IP_TRUST", undefined as unknown as string);

        const env = await import("@/lib/env");

        expect(typeof env.clientIpConfig).toBe("function");
        expect(() => env.clientIpConfig()).toThrow("CLIENT_IP_TRUST must be set in production");
    });
});
