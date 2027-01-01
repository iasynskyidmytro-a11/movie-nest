import { inspect } from "node:util";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SettingError } from "@/lib/setting-error";

// `instrumentation.ts → register()`: what happens once when a server
// process starts - and what must NOT happen during a build or in the Edge
// runtime. It also says which images the pages before sign-in and the User Guide have to do without.
// For the request limiter that is two things: its settings are
// checked (a wrong one makes the hook fail - Next.js then serves nothing), and the periodic cleanup of
// expired counters is started - once per process.

const env = vi.hoisted(() => ({ rateLimitConfig: vi.fn(), mailDailyLimit: vi.fn(() => 100), appCommit: vi.fn((): string | null | undefined => "0123abc"), LANDING_IMAGES: "", GUIDE_IMAGES: "" }));
vi.mock("@/lib/env", () => env);

const limiter = vi.hoisted(() => ({ startRateLimitCleanup: vi.fn(() => true) }));
vi.mock("@/lib/rate-limit", () => limiter);

const monitoring = vi.hoisted(() => ({ startMonitoring: vi.fn() }));
vi.mock("@/lib/monitoring/start", () => monitoring);

const clientIp = vi.hoisted(() => ({ checkClientIpSetup: vi.fn(() => "none"), startedThroughServer: vi.fn(() => true) }));
vi.mock("@/lib/client-ip", () => clientIp);

async function register(vars: { NEXT_RUNTIME?: string; NEXT_PHASE?: string; NODE_ENV?: string; NEXT_PUBLIC_APP_URL?: string }) {
    vi.resetModules();
    vi.stubEnv("NEXT_RUNTIME", vars.NEXT_RUNTIME as string);
    vi.stubEnv("NEXT_PHASE", vars.NEXT_PHASE as string);
    vi.stubEnv("NODE_ENV", "NODE_ENV" in vars ? vars.NODE_ENV : "production");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", vars.NEXT_PUBLIC_APP_URL ?? "https://app.example.com");
    const instrumentation = await import("@/instrumentation");
    await instrumentation.register();
}

/** Everything but an explicit `development`, a variable that is not set included. */
const NOT_DEVELOPMENT = [undefined, "test", "production"];

const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
const said = vi.spyOn(console, "log").mockImplementation(() => {});

beforeEach(() => {
    warnings.mockClear();
    said.mockClear();
    env.appCommit.mockReset();
    env.appCommit.mockReturnValue("0123abc");
    env.rateLimitConfig.mockReset();
    env.rateLimitConfig.mockReturnValue({ store: "memory", keySecret: null });
    env.mailDailyLimit.mockReset();
    env.mailDailyLimit.mockReturnValue(100);
    limiter.startRateLimitCleanup.mockClear();
    monitoring.startMonitoring.mockReset();
    clientIp.checkClientIpSetup.mockReset();
    clientIp.checkClientIpSetup.mockReturnValue("none");
    clientIp.startedThroughServer.mockReset();
    clientIp.startedThroughServer.mockReturnValue(true);
});

afterEach(() => {
    vi.unstubAllEnvs();
});

describe("register() - a server that starts", () => {
    it.each(["phase-production-server", "phase-development-server", undefined])(
        "Node.js runtime, phase %s: the settings are checked and the cleanup is started",
        async (phase) => {
            await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: phase });

            expect(env.rateLimitConfig).toHaveBeenCalledTimes(1);
            expect(clientIp.checkClientIpSetup).toHaveBeenCalledTimes(1);
            expect(limiter.startRateLimitCleanup).toHaveBeenCalledTimes(1);
        },
    );

    it("missing images are named in the log, and the server starts all the same", async () => {
        await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" });

        expect(warnings.mock.calls).toEqual([
            [expect.stringContaining("LANDING_IMAGES has none of them")],
            [expect.stringContaining("GUIDE_IMAGES has none of them")],
        ]);
        expect(limiter.startRateLimitCleanup).toHaveBeenCalledTimes(1);
    });

    it("the version is named once", async () => {
        await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" });

        expect(said.mock.calls).toEqual([["[server] version: commit 0123abc"]]);
    });

    it("a wrong version is no reason to serve nothing: the log says that it is left out", async () => {
        env.appCommit.mockReturnValue(null);

        await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" });

        expect(warnings.mock.calls.flat().filter((line) => String(line).includes("APP_COMMIT"))).toHaveLength(1);
        expect(said.mock.calls).toEqual([[expect.stringMatching(/^\[server\] version: (?:build [\w-]+|unknown)$/)]]);
        expect(limiter.startRateLimitCleanup).toHaveBeenCalledTimes(1);
    });

    it("a wrong limit on emails makes the hook fail", async () => {
        env.mailDailyLimit.mockImplementation(() => { throw new SettingError("[env] Missing required env var in production: MAIL_DAILY_LIMIT"); });

        await expect(register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" })).rejects.toThrow("MAIL_DAILY_LIMIT");
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });

    it("all mail stopped by the setting: the server starts, and the log says so once", async () => {
        env.mailDailyLimit.mockReturnValue(0);

        await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" });

        expect(warnings.mock.calls.flat().filter((line) => String(line).includes("[mail-budget]"))).toEqual(["[mail-budget] MAIL_DAILY_LIMIT is 0: no email is sent"]);
        expect(limiter.startRateLimitCleanup).toHaveBeenCalledTimes(1);
    });

    it("a wrong address of the app makes the hook fail, and the message names the variable", async () => {
        await expect(register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server", NEXT_PUBLIC_APP_URL: "/" }))
            .rejects.toThrow("[env] NEXT_PUBLIC_APP_URL");
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });

    it("a wrong client-address setting makes the hook fail as well", async () => {
        clientIp.checkClientIpSetup.mockImplementation(() => { throw new SettingError("[env] CLIENT_IP_TRUST must be set in production"); });

        await expect(register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" }))
            .rejects.toThrow("CLIENT_IP_TRUST must be set in production");
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });

    it("production started with `next start` instead of server.js: the hook fails - nobody could be told from anybody", async () => {
        clientIp.startedThroughServer.mockReturnValue(false);

        await expect(register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server", NODE_ENV: "production" }))
            .rejects.toThrow("start the app with `npm start` (node server.js)");
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });

    it("development started without server.js is not fatal (the limited requests are refused there, and the log says why)", async () => {
        clientIp.startedThroughServer.mockReturnValue(false);

        await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-development-server", NODE_ENV: "development" });

        expect(limiter.startRateLimitCleanup).toHaveBeenCalledTimes(1);
    });

    it("a wrong limiter setting makes the hook fail - and no cleanup is started behind it", async () => {
        env.rateLimitConfig.mockImplementation(() => { throw new SettingError('[env] RATE_LIMIT_STORE must be "postgres" in production (it is not set)'); });

        await expect(register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" }))
            .rejects.toThrow('RATE_LIMIT_STORE must be "postgres" in production');
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });
});

describe("register() - the monitoring", () => {
    it.each<[string, Parameters<typeof register>[0], number]>([
        ["a server in production",              { NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" }, 1],
        ["a server in development",             { NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-development-server", NODE_ENV: "development" }, 0],
        ["a build",                             { NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-build" }, 0],
        ["a runtime that is not that of Node.js", { NEXT_RUNTIME: "edge", NEXT_PHASE: "phase-production-server" }, 0],
    ])("%s: started %#", async (_what, vars, times) => {
        await register(vars);

        expect(monitoring.startMonitoring).toHaveBeenCalledTimes(times);
    });

    it("a wrong setting stops the start before it", async () => {
        env.rateLimitConfig.mockImplementation(() => { throw new SettingError("[env] wrong"); });

        await expect(register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" })).rejects.toThrow("[env] wrong");

        expect(monitoring.startMonitoring).not.toHaveBeenCalled();
    });

    it("that it cannot be started is a line in the log: the app serves all the same", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        monitoring.startMonitoring.mockImplementation(() => { throw new TypeError("FAKE"); });

        await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" });

        expect(errors.mock.calls).toEqual([["[monitoring] could not be started: TypeError"]]);
    });
});

describe("register() - what Next.js is given to print when the start fails", () => {
    const failed = Object.assign(new Error("FAKE_MESSAGE"), { code: "ECONNREFUSED", secret: "FAKE_FIELD", cause: new TypeError("FAKE_CAUSE") });
    const start = (NODE_ENV: string | undefined) => {
        env.rateLimitConfig.mockImplementation(() => { throw failed; });
        return register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server", NODE_ENV }).catch((err: unknown) => err);
    };

    it.each(NOT_DEVELOPMENT)("NODE_ENV %s: the start still fails, with the kind of the error and no path, no field and no text of it", async (mode) => {
        const thrown = await start(mode);

        expect(thrown).toBeInstanceOf(Error);
        expect(inspect(thrown)).toMatch(/^\[?Error: Error ECONNREFUSED < TypeError - the connection was refused\]?$/);
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });

    it("in development: the error itself", async () => {
        expect(await start("development")).toBe(failed);
    });
});

describe("register() - where nothing of the limiter may run", () => {
    it("during `next build`: no settings are asked for, no timer is left behind", async () => {
        // Even settings that would be refused do not matter to a build.
        env.rateLimitConfig.mockImplementation(() => { throw new Error("must not be asked during a build"); });

        await register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-build", NEXT_PUBLIC_APP_URL: "/" });

        expect(env.rateLimitConfig).not.toHaveBeenCalled();
        expect(env.mailDailyLimit).not.toHaveBeenCalled();
        expect(clientIp.checkClientIpSetup).not.toHaveBeenCalled();
        expect(clientIp.startedThroughServer).not.toHaveBeenCalled();
        expect(warnings).not.toHaveBeenCalled();
        expect(said).not.toHaveBeenCalled();
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });

    it.each(["edge", undefined])("runtime %s (not a Node.js server): nothing at all", async (runtime) => {
        await register({ NEXT_RUNTIME: runtime, NEXT_PHASE: "phase-production-server" });

        expect(env.rateLimitConfig).not.toHaveBeenCalled();
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });
});

describe("onRequestError() - an error that our code did not catch", () => {
    const FAKE = Object.assign(new Error("FAKE_MESSAGE"), { name: "PrismaClientKnownRequestError", code: "P2010", meta: { code: "42P01", message: "FAKE_META" }, digest: "1234567" });
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});

    async function report(err: unknown, { method = "GET", vars = {} }: { method?: string; vars?: Record<string, string | undefined> } = {}) {
        printed.mockClear();
        for (const [name, value] of Object.entries({ NEXT_RUNTIME: "nodejs", NODE_ENV: "production", ...vars })) vi.stubEnv(name, value);
        const { onRequestError } = await import("@/instrumentation");
        await onRequestError(
            err,
            { path: "/api/item/FAKE_ID?q=FAKE_QUERY", method, headers: { cookie: "FAKE_COOKIE" } },
            { routerKind: "App Router", routePath: "/api/item/[id]", routeType: "route", revalidateReason: undefined },
        );
        return printed.mock.calls;
    }

    it.each(NOT_DEVELOPMENT)("NODE_ENV %s, one line: the method, the pattern of the route, the code the page shows and the kind of the error", async (mode) => {
        expect(await report(FAKE, { vars: { NODE_ENV: mode } })).toEqual([["[request] GET /api/item/[id] failed (route, digest 1234567): PrismaClientKnownRequestError P2010 42P01 - a table is missing: a migration may not have been applied"]]);
    });

    it("a digest or a method that is not one is left out", async () => {
        expect(await report(Object.assign(new Error("FAKE"), { digest: "FAKE_DIGEST" }), { method: "FAKE_METHOD" }))
            .toEqual([[expect.stringMatching(/^\[request\] other method \/api\/item\/\[id\] failed \(route\): Error$/)]]);
    });

    it("in development Next.js prints the error itself, so nothing is added", async () => {
        expect(await report(FAKE, { vars: { NODE_ENV: "development" } })).toEqual([]);
    });
});
