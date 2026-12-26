import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// `instrumentation.ts → register()`: what happens once when a server
// process starts - and what must NOT happen during a build or in the Edge
// runtime. It also says which images the pages before sign-in and the User Guide have to do without.
// For the request limiter that is two things: its settings are
// checked (a wrong one makes the hook fail - Next.js then serves nothing), and the periodic cleanup of
// expired counters is started - once per process.

const env = vi.hoisted(() => ({ rateLimitConfig: vi.fn(), mailDailyLimit: vi.fn(() => 100), LANDING_IMAGES: "", GUIDE_IMAGES: "" }));
vi.mock("@/lib/env", () => env);

const limiter = vi.hoisted(() => ({ startRateLimitCleanup: vi.fn(() => true) }));
vi.mock("@/lib/rate-limit", () => limiter);

const clientIp = vi.hoisted(() => ({ checkClientIpSetup: vi.fn(() => "none"), startedThroughServer: vi.fn(() => true) }));
vi.mock("@/lib/client-ip", () => clientIp);

async function register(vars: { NEXT_RUNTIME?: string; NEXT_PHASE?: string; NODE_ENV?: string; NEXT_PUBLIC_APP_URL?: string }) {
    vi.resetModules();
    vi.stubEnv("NEXT_RUNTIME", vars.NEXT_RUNTIME as string);
    vi.stubEnv("NEXT_PHASE", vars.NEXT_PHASE as string);
    vi.stubEnv("NODE_ENV", vars.NODE_ENV ?? "production");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", vars.NEXT_PUBLIC_APP_URL ?? "https://app.example.com");
    const instrumentation = await import("@/instrumentation");
    await instrumentation.register();
}

const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});

beforeEach(() => {
    warnings.mockClear();
    env.rateLimitConfig.mockReset();
    env.rateLimitConfig.mockReturnValue({ store: "memory", keySecret: null });
    env.mailDailyLimit.mockReset();
    env.mailDailyLimit.mockReturnValue(100);
    limiter.startRateLimitCleanup.mockClear();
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

    it("a wrong limit on emails makes the hook fail", async () => {
        env.mailDailyLimit.mockImplementation(() => { throw new Error("[env] Missing required env var in production: MAIL_DAILY_LIMIT"); });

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
        clientIp.checkClientIpSetup.mockImplementation(() => { throw new Error("[env] CLIENT_IP_TRUST must be set in production"); });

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
        env.rateLimitConfig.mockImplementation(() => { throw new Error('[env] RATE_LIMIT_STORE must be "postgres" in production (it is not set)'); });

        await expect(register({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" }))
            .rejects.toThrow('RATE_LIMIT_STORE must be "postgres" in production');
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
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
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });

    it.each(["edge", undefined])("runtime %s (not a Node.js server): nothing at all", async (runtime) => {
        await register({ NEXT_RUNTIME: runtime, NEXT_PHASE: "phase-production-server" });

        expect(env.rateLimitConfig).not.toHaveBeenCalled();
        expect(limiter.startRateLimitCleanup).not.toHaveBeenCalled();
    });
});
