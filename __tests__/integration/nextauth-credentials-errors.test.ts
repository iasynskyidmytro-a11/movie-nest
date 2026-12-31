import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach, type MockInstance } from "vitest";
import { createRequire } from "module";
import path from "path";
import { format } from "util";
import { NextRequest } from "next/server";

/**
 * What a browser receives when a sign-in - by the emailed code or link, or
 * with Google - cannot be checked, and what is written to the log then:
 * through NextAuth's OWN handler, not a stand-in: the route file, the real
 * `next-auth` library, the real `authOptions`. Only what is underneath is
 * replaced (the database client, the limiter, the limit on emails, the code
 * check, the session registry, the exchange with Google).
 *
 * Why it matters: NextAuth copies the message of whatever `authorize` or
 * the `signIn` callback throws into its answer
 * (`next-auth/core/routes/callback.js`). A database error let through would
 * go to the browser that way, with the database's address and the failing
 * statement in it.
 *
 * Checked on the bytes of the answer - status, every header, the body:
 * nothing of the inside may be in there, whatever went wrong.
 */

// ── What NextAuth's route handler reads the request from ─────────────────────
//
// The library asks Next.js for the headers and cookies of "the current
// request" with a plain `require("next/headers")`, which only works inside a
// running server. Here that module is replaced - for the library's `require`
// through Node's own module cache, for the app's `import` through vi.mock -
// by one that hands out what the test's request carries.

const current = vi.hoisted(() => ({ headers: new Headers(), cookies: [] as Array<{ name: string; value: string }> }));
const nextHeaders = vi.hoisted(() => ({
    headers: async () => current.headers,
    cookies: async () => ({ getAll: () => current.cookies }),
}));
vi.mock("next/headers", () => nextHeaders);

const nodeRequire = createRequire(import.meta.url);
const NEXT_HEADERS_FILE = nodeRequire.resolve("next/headers");
let nextHeadersBefore: NodeJS.Module | undefined;

// ── What is underneath ───────────────────────────────────────────────────────

const { db, adapter } = vi.hoisted(() => ({
    db: {
        user:         { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
        account:      { findUnique: vi.fn(), create: vi.fn() },
        $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    },
    adapter: { getUserByAccount: vi.fn(), getUserByEmail: vi.fn(), getUser: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@next-auth/prisma-adapter", () => ({ PrismaAdapter: vi.fn(() => adapter) }));
// The limiter's answer is the test's to give; the caller's network address
// is worked out by the real `lib/client-ip.ts` (nothing stands in front of
// the app here: the address of the connection is the caller).
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => ({ trust: "none" }),
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
    allow: vi.fn(),
}));
// The site's limit on emails, closed: a Google sign-in that needs no email neither asks it nor waits for it.
vi.mock("@/lib/mail-budget", () => ({ reserveEmail: vi.fn(async () => null) }));
vi.mock("@/lib/auth/email-signin", () => ({
    redeemEmailSignInByCode:  vi.fn(),
    redeemEmailSignInByToken: vi.fn(),
}));
vi.mock("@/lib/auth/google-pending", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/auth/google-pending")>()),
    linkPendingGoogleAccount: vi.fn(),
}));
vi.mock("@/lib/auth/sessions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/auth/sessions")>()),
    createSession:               vi.fn(),
    checkSession:                vi.fn(),
    revokeSession:               vi.fn(),
    cleanupExpiredSessionsIfDue: vi.fn(),
}));
// The sign-out gate of the route is not what is tested here.
vi.mock("@/lib/auth/sign-out-gate", () => ({ gateSignOut: vi.fn(async () => null) }));

import { allow } from "@/lib/rate-limit";
import { reserveEmail } from "@/lib/mail-budget";
import { redeemEmailSignInByCode, redeemEmailSignInByToken } from "@/lib/auth/email-signin";
import { createSession } from "@/lib/auth/sessions";

const ORIGIN = "http://localhost:3000";
const CLIENT_IP = "203.0.113.7";
const EMAIL = "person@example.com";
const CODE = "481516";
const LINK_TOKEN = "link-token-2342";
const GMAIL = "person@gmail.com";
const GOOGLE_SUB = "google-sub-123";

// Everything of the inside that a failing database could put into an error.
const DATABASE_SAYS =
    "\nInvalid `prisma.emailSignIn.updateMany()` invocation:\n\n" +
    "Can't reach database server at `db.internal.example:5432`\n\n" +
    "SELECT \"public\".\"EmailSignIn\".\"id\" FROM \"public\".\"EmailSignIn\" WHERE \"emailNormalized\" = $1\n" +
    "    at async redeemEmailSignInByCode (D:\\app\\lib\\auth\\email-signin.ts:281:22)";
const databaseDown = () => Object.assign(new Error(DATABASE_SAYS), { name: "PrismaClientInitializationError", code: "P1001" });

const NEVER_IN_AN_ANSWER = [
    "db.internal.example", "5432", "prisma", "Prisma", "SELECT", "EmailSignIn", "emailNormalized",
    "invocation", "email-signin.ts", "D:\\app", "at async", "P1001",
    // Nor the limiter's key material.
    "RateLimitCounter", CLIENT_IP,
];

// The step in which NextAuth exchanges the code Google sent for the person's
// profile. Not exported by the package, hence by its file; the library reads
// the function from this object at every call.
const googleExchange = nodeRequire(path.resolve("node_modules/next-auth/core/lib/oauth/callback.js")) as { default: () => Promise<unknown> };

type Route = typeof import("@/app/api/auth/[...nextauth]/route");
let route: Route;

function request(method: "GET" | "POST", action: string[], form?: Record<string, string>, query = ""): NextRequest {
    const headers = new Headers(current.headers);
    if (form) headers.set("content-type", "application/x-www-form-urlencoded");
    if (current.cookies.length > 0) headers.set("cookie", current.cookies.map((c) => `${c.name}=${c.value}`).join("; "));
    return new NextRequest(`${ORIGIN}/api/auth/${action.join("/")}${query}`, {
        method,
        headers,
        body: form ? new URLSearchParams(form).toString() : undefined,
    });
}
const context = (...nextauth: string[]) => ({ params: Promise.resolve({ nextauth }) });

/** A browser that has fetched NextAuth's CSRF token: the cookie is kept, the token returned. */
async function csrf(): Promise<string> {
    current.cookies = [];
    const res = await route.GET(request("GET", ["csrf"]), context("csrf"));
    const { csrfToken } = (await res.json()) as { csrfToken: string };
    for (const cookie of res.headers.getSetCookie()) {
        const [pair] = cookie.split(";");
        const at = pair.indexOf("=");
        current.cookies.push({ name: pair.slice(0, at), value: decodeURIComponent(pair.slice(at + 1)) });
    }
    return csrfToken;
}

type Answer = { status: number; error: string | null; url: string | null; raw: string; cookies: string[] };

/** One attempt to sign in with a code or a link, the way the form's `signIn()` sends it. */
async function attempt(credentials: Record<string, string>): Promise<Answer> {
    const csrfToken = await csrf();
    const res = await route.POST(
        request("POST", ["callback", "email-code"], { csrfToken, json: "true", callbackUrl: `${ORIGIN}/auth/redirect`, ...credentials }),
        context("callback", "email-code"),
    );
    return read(res);
}

/** The browser comes back from Google, which confirmed who it is. The person is real for NextAuth from here on. */
async function backFromGoogle(): Promise<Answer> {
    const exchange = vi.spyOn(googleExchange, "default").mockResolvedValue({
        profile:      { id: GOOGLE_SUB, email: GMAIL, name: "A Person" },
        account:      { provider: "google", type: "oauth", providerAccountId: GOOGLE_SUB },
        OAuthProfile: { sub: GOOGLE_SUB, email: GMAIL, email_verified: true },
        cookies:      [],
    });
    try {
        return await read(await route.GET(request("GET", ["callback", "google"]), context("callback", "google")));
    } finally {
        exchange.mockRestore();
    }
}

async function read(res: Response): Promise<Answer> {
    const body = await res.text();
    const headerLines = [...res.headers.entries()].map(([name, value]) => `${name}: ${value}`).join("\n");
    let url: string | null = null;
    try { url = (JSON.parse(body) as { url?: string }).url ?? null; } catch { /* not JSON */ }
    url ??= res.headers.get("location");
    return {
        status:  res.status,
        url,
        error:   url ? new URL(url, ORIGIN).searchParams.get("error") : null,
        // Everything the browser gets: status line, headers, body.
        raw:     `${res.status}\n${headerLines}\n\n${body}`,
        cookies: res.headers.getSetCookie(),
    };
}

const sessionCookieSet = (answer: Answer) =>
    answer.cookies.some((cookie) => /session-token=[^;]+/.test(cookie) && !/session-token=;/.test(cookie));

// The value of NextAuth's CSRF cookie: 32 random bytes and a hash, both in hex.
// Four digits such as those of the port turn up in it by chance. Only a value of
// exactly this form is left out of the search; anything else in its place is read.
const RANDOM_CSRF_VALUE = /(?<=^set-cookie: next-auth\.csrf-token=)[0-9a-f]{64}%7C[0-9a-f]{64}(?=; )/gm;

function expectNothingInternal(answer: Answer) {
    const readable = answer.raw.replace(RANDOM_CSRF_VALUE, "random");
    for (const inside of NEVER_IN_AN_ANSWER) expect(readable).not.toContain(inside);
}

let logged: MockInstance<typeof console.error>;
let warned: MockInstance<typeof console.warn>;
// As a console prints it: an object with everything inside it.
const logText = () => [...logged.mock.calls, ...warned.mock.calls].map((call: unknown[]) => format(...call)).join("\n");

beforeAll(async () => {
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-32-chars-long-enough!");
    vi.stubEnv("NEXTAUTH_URL", ORIGIN);
    nextHeadersBefore = nodeRequire.cache[NEXT_HEADERS_FILE];
    nodeRequire.cache[NEXT_HEADERS_FILE] = { id: NEXT_HEADERS_FILE, filename: NEXT_HEADERS_FILE, loaded: true, exports: nextHeaders } as unknown as NodeJS.Module;
    route = await import("@/app/api/auth/[...nextauth]/route");
});

afterAll(() => {
    vi.unstubAllEnvs();
    if (nextHeadersBefore) nodeRequire.cache[NEXT_HEADERS_FILE] = nextHeadersBefore;
    else delete nodeRequire.cache[NEXT_HEADERS_FILE];
});

beforeEach(() => {
    vi.clearAllMocks();
    // The address of the connection, as `server.js` writes it onto every request.
    current.headers = new Headers({ host: "localhost:3000", "x-movienest-peer-address": CLIENT_IP, "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0" });
    current.cookies = [];
    vi.mocked(allow).mockResolvedValue(true);
    vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: true, user: { id: "u1", email: EMAIL } });
    vi.mocked(redeemEmailSignInByToken).mockResolvedValue({ ok: true, user: { id: "u1", email: EMAIL } });
    vi.mocked(createSession).mockResolvedValue({ id: "sess_1", expiresAt: new Date("2027-01-01T00:00:00Z") });
    db.user.findUnique.mockResolvedValue({ nickname: null });
    db.user.update.mockResolvedValue({});
    db.account.findUnique.mockResolvedValue(null);
    db.account.create.mockResolvedValue({});
    adapter.getUserByAccount.mockResolvedValue(null);
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
    warned = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
    logged.mockRestore();
    warned.mockRestore();
});

describe("sign-in with a code, through NextAuth's own handler", () => {

    it("the harness is the real thing: a right code signs in - 200, the way on, a session cookie", async () => {
        const answer = await attempt({ email: EMAIL, code: CODE });

        expect(answer.status).toBe(200);
        expect(answer.error).toBeNull();
        expect(answer.url).toBe(`${ORIGIN}/auth/redirect`);
        expect(sessionCookieSet(answer)).toBe(true);
        expect(redeemEmailSignInByCode).toHaveBeenCalledWith(EMAIL, CODE);
        expect(allow).toHaveBeenCalledWith({ scope: "email-signin:redeem:ip", id: CLIENT_IP }, 20, 15 * 60 * 1000);
    });

    it("a wrong code: 401 and its own name - not 'unavailable'", async () => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason: "invalid" });

        const answer = await attempt({ email: EMAIL, code: "000000" });

        expect(answer.status).toBe(401);
        expect(answer.error).toBe("EmailCodeInvalid");
        expect(sessionCookieSet(answer)).toBe(false);
    });

    it("too many attempts from the address: 401 and 'RateLimit', nothing is checked", async () => {
        vi.mocked(allow).mockResolvedValue(false);

        const answer = await attempt({ email: EMAIL, code: CODE });

        expect(answer.status).toBe(401);
        expect(answer.error).toBe("RateLimit");
        expect(redeemEmailSignInByCode).not.toHaveBeenCalled();
    });
});

describe("the sign-in cannot be checked: refused, and nothing of the inside leaves", () => {

    it("the limit's store does not answer: 401 'SignInUnavailable', no session, the code is not even looked at", async () => {
        vi.mocked(allow).mockRejectedValue(Object.assign(new Error("Rate limit store unavailable: consume"), {
            name:  "RateLimitUnavailableError",
            cause: databaseDown(),
        }));

        const answer = await attempt({ email: EMAIL, code: CODE });

        expect(answer.status).toBe(401);
        expect(answer.error).toBe("SignInUnavailable");
        expect(sessionCookieSet(answer)).toBe(false);
        expect(redeemEmailSignInByCode).not.toHaveBeenCalled();
        expect(createSession).not.toHaveBeenCalled();
        expectNothingInternal(answer);
    });

    it("the database fails while the code is checked: the same neutral answer instead of the database's words", async () => {
        vi.mocked(redeemEmailSignInByCode).mockRejectedValue(databaseDown());

        const answer = await attempt({ email: EMAIL, code: CODE });

        expect(answer.status).toBe(401);
        expect(answer.error).toBe("SignInUnavailable");
        expect(sessionCookieSet(answer)).toBe(false);
        expect(createSession).not.toHaveBeenCalled();
        expectNothingInternal(answer);
        // The code and the address the person typed are not echoed either.
        expect(answer.raw).not.toContain(CODE);
        expect(answer.raw).not.toContain(EMAIL);
    });

    it("the same for the emailed link", async () => {
        vi.mocked(redeemEmailSignInByToken).mockRejectedValue(databaseDown());

        const answer = await attempt({ token: LINK_TOKEN });

        expect(answer.status).toBe(401);
        expect(answer.error).toBe("SignInUnavailable");
        expect(sessionCookieSet(answer)).toBe(false);
        expectNothingInternal(answer);
        expect(answer.raw).not.toContain(LINK_TOKEN);
    });

    it("the caller's address cannot be worked out: the same neutral refusal - no made-up address, no session", async () => {
        current.headers.delete("x-movienest-peer-address");
        // What a client could send in its place is not believed.
        current.headers.set("x-forwarded-for", "198.51.100.1");
        current.headers.set("x-real-ip", "198.51.100.2");

        const answer = await attempt({ email: EMAIL, code: CODE });

        expect(answer.status).toBe(401);
        expect(answer.error).toBe("SignInUnavailable");
        expect(sessionCookieSet(answer)).toBe(false);
        expect(allow).not.toHaveBeenCalled();
        expect(redeemEmailSignInByCode).not.toHaveBeenCalled();
        expect(answer.raw).not.toContain("198.51.100.");
    });

    it("forged address headers next to the real connection address change nothing: the limit is counted for the connection", async () => {
        current.headers.set("x-forwarded-for", "198.51.100.1, 198.51.100.9");
        current.headers.set("x-real-ip", "198.51.100.2");
        current.headers.set("cf-connecting-ip", "198.51.100.3");
        current.headers.set("x-movienest-client-ip", "198.51.100.4");

        const answer = await attempt({ email: EMAIL, code: CODE });

        expect(answer.status).toBe(200);
        expect(allow).toHaveBeenCalledWith({ scope: "email-signin:redeem:ip", id: CLIENT_IP }, 20, 15 * 60 * 1000);
    });

    it("what is logged: the kind of the failure - not the address of the database, the statement, the code or the caller", async () => {
        vi.mocked(redeemEmailSignInByCode).mockRejectedValue(databaseDown());

        await attempt({ email: EMAIL, code: CODE });

        const said = logText();
        expect(said).toContain("[auth] email sign-in could not be checked: PrismaClientInitializationError P1001");
        for (const inside of ["db.internal.example", "5432", "SELECT", "EmailSignIn", EMAIL, CODE, CLIENT_IP]) {
            expect(said).not.toContain(inside);
        }
    });

    it("an error with a message made to look like a known name does not get through either", async () => {
        // Whatever the text: only refusals the code itself decided on keep their name.
        vi.mocked(redeemEmailSignInByCode).mockRejectedValue(new Error("EmailCodeInvalid"));

        const answer = await attempt({ email: EMAIL, code: CODE });

        expect(answer.error).toBe("SignInUnavailable");
    });
});

describe("after the code was accepted: the session cannot be stored", () => {
    // Outside `authorize`. NextAuth builds no answer of its own for this:
    // its handler throws, and Next.js answers a bare 500 that carries no
    // text of the error (a production server never sends one). What is
    // pinned here: NextAuth does not turn the error into an answer - so
    // there is nothing for its words to travel in - and nobody is signed in.

    it("the registry cannot store the session: the handler throws - no answer is built, no cookie is set", async () => {
        vi.mocked(createSession).mockRejectedValue(Object.assign(new Error("Session store unavailable: create"), {
            name:  "SessionStoreUnavailableError",
            cause: databaseDown(),
        }));

        const thrown = await attempt({ email: EMAIL, code: CODE }).then(() => null, (error: unknown) => error);

        expect(thrown).toBeInstanceOf(Error);
        // The registry's own error names the operation and nothing else.
        expect((thrown as Error).message).toBe("Session store unavailable: create");
    });
});

describe("the return from Google, through NextAuth's own handler", () => {
    const signedInAs = { id: "u1", email: GMAIL, emailVerified: null };

    it("the harness is the real thing: a known Google account signs in - the way on, a session cookie", async () => {
        adapter.getUserByAccount.mockResolvedValue(signedInAs);
        db.account.findUnique.mockResolvedValue({ id: 1, userId: "u1" });

        const answer = await backFromGoogle();

        expect(answer.status).toBe(302);
        expect(answer.error).toBeNull();
        expect(sessionCookieSet(answer)).toBe(true);
        expect(reserveEmail).not.toHaveBeenCalled();
        expect(logText()).toBe("");
    });

    it.each([
        ["the Google link is looked up",      () => db.account.findUnique.mockRejectedValue(databaseDown())],
        ["the account is looked up",          () => db.user.findUnique.mockRejectedValue(databaseDown())],
        ["the Google link is being stored",   () => db.account.create.mockRejectedValue(databaseDown())],
    ])("the database fails while %s: back to the sign-in page with a fixed name, nobody is signed in", async (_when, fail) => {
        fail();

        const answer = await backFromGoogle();

        expectNothingInternal(answer);
        expect(answer.url).toBe("/login?error=SignInUnavailable");
        expect(sessionCookieSet(answer)).toBe(false);
        expect(createSession).not.toHaveBeenCalled();
        // The log names the kind of the failure and the call, and nothing else of its text.
        expect(logText()).toBe("[auth] Google sign-in could not be checked: PrismaClientInitializationError P1001 - the database server cannot be reached; query emailSignIn.updateMany");
    });

    it("the database is down from the first question on, which NextAuth asks itself: its own fixed name, and only the kind in the log", async () => {
        adapter.getUserByAccount.mockRejectedValue(databaseDown());

        const answer = await backFromGoogle();

        expect(answer.error).toBe("Callback");
        expectNothingInternal(answer);
        expect(logText()).toContain("[next-auth][error][adapter_error_getUserByAccount]: PrismaClientInitializationError P1001");
        for (const inside of ["db.internal.example", "5432", "SELECT", "email-signin.ts"]) expect(logText()).not.toContain(inside);
    });
});

describe("the search for the inside of the app in an answer", () => {

    it("digits of the port that stand in the random CSRF token by chance are no leak", async () => {
        const randomHex = "19034ffad0a184c2ed5f5e225d6197354321961c1bc8631c43fd15a9143c9f3b";
        // NextAuth calls `randomBytes` on the object its own `require` gives, so it is
        // replaced there and not on an import. What `require` gives has no type: the cast.
        const random = vi.spyOn(nodeRequire("crypto") as typeof import("crypto"), "randomBytes")
            .mockImplementationOnce(() => Buffer.from(randomHex, "hex"));
        db.account.create.mockRejectedValue(databaseDown());

        const answer = await backFromGoogle().finally(() => random.mockRestore());

        expect(randomHex).toContain("5432");
        expect(answer.raw).toContain(`next-auth.csrf-token=${randomHex}%7C`);
        expectNothingInternal(answer);
    });

    const HEX = "0".repeat(64);
    it.each([
        ["in the address",                    "302\nlocation: /login?error=db:5432\n\n"],
        ["in the body",                       '401\ncontent-type: application/json\n\n{"url":"http://db:5432"}'],
        ["in another cookie",                 "302\nset-cookie: next-auth.callback-url=5432; Path=/\n\n"],
        ["in place of the token",             "302\nset-cookie: next-auth.csrf-token=5432; Path=/\n\n"],
        ["behind the token",                  `302\nset-cookie: next-auth.csrf-token=${HEX}%7C${HEX}5432; Path=/\n\n`],
        ["in an attribute of the same cookie", `302\nset-cookie: next-auth.csrf-token=${HEX}%7C${HEX}; Path=/5432\n\n`],
    ])("the port is still found %s", (_where, raw) => {
        const answer: Answer = { status: 302, error: null, url: null, cookies: [], raw };

        expect(() => expectNothingInternal(answer)).toThrow("5432");
    });
});

describe("what a caller without a session can write into the log", () => {
    const WORDS = "made-up-line [auth] admin signed in";

    it.each(["error", "warn"])("nothing through NextAuth's log endpoint (%s)", async (level) => {
        const res = await route.POST(request("POST", ["_log"], { level, code: WORDS, message: WORDS }), context("_log"));

        expect(res.status).toBe(200);
        expect(logText()).toBe("");
    });

    it.each([
        ["a return from Google with an error",     ["callback", "google"], `?error=${encodeURIComponent(WORDS)}&error_description=${encodeURIComponent(WORDS)}`],
        ["a way back that is not an address",      ["signin"],             `?callbackUrl=${encodeURIComponent(WORDS)}`],
    ])("not the text of %s - that it happened is still logged", async (_what, action, query) => {
        await route.GET(request("GET", action, undefined, query), context(...action));

        expect(logText()).toContain("[next-auth][error]");
        expect(logText()).not.toContain("made-up-line");
    });
});
