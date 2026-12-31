import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach, type MockInstance } from "vitest";
import type { Prisma } from "@prisma/client";

const { db } = vi.hoisted(() => ({
    db: {
        user: {
            findUnique: vi.fn(),
            update:     vi.fn<(args: Prisma.UserUpdateArgs) => Promise<unknown>>(),
            create:     vi.fn<(args: Prisma.UserCreateArgs) => Promise<unknown>>(),
        },
        account: { findUnique: vi.fn(), create: vi.fn<(args: Prisma.AccountCreateArgs) => Promise<unknown>>() },
        $transaction: vi.fn(async (ops: unknown) => (Array.isArray(ops) ? Promise.all(ops) : ops)),
    },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@next-auth/prisma-adapter", () => ({ PrismaAdapter: vi.fn(() => ({})) }));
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
// Real token functions (the redirect must carry a token that verifies);
// only the database-writing link step is replaced.
vi.mock("@/lib/auth/google-pending", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/auth/google-pending")>()),
    linkPendingGoogleAccount: vi.fn(),
}));
// The session registry is replaced here: its own logic is covered by
// `__tests__/unit/sessions.test.ts` and, against PostgreSQL, by
// `user-sessions-postgres.test.ts`. What is tested below is how NextAuth's
// callbacks use it. How it names a failure for the log stays real.
vi.mock("@/lib/auth/sessions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/auth/sessions")>()),
    createSession:               vi.fn(),
    checkSession:                vi.fn(),
    revokeSession:               vi.fn(),
    cleanupExpiredSessionsIfDue: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: vi.fn(), cookies: vi.fn() }));

import type { Session, User } from "next-auth";
import type { AdapterAccount, AdapterUser } from "next-auth/adapters";
import type { JWT } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { allow } from "@/lib/rate-limit";
import { reserveEmail } from "@/lib/mail-budget";
import { redeemEmailSignInByCode, redeemEmailSignInByToken } from "@/lib/auth/email-signin";
import { linkPendingGoogleAccount, verifyGooglePendingToken } from "@/lib/auth/google-pending";
import { SessionRevokedError } from "@/lib/auth/session-revoked";
import { checkSession, cleanupExpiredSessionsIfDue, createSession, revokeSession, SessionStoreUnavailableError } from "@/lib/auth/sessions";
import { cookies, headers } from "next/headers";
import { SESSION_EXPIRED_PATH } from "@/lib/auth/require-user";

// CredentialsProvider keeps what it was given under `.options`, which NextAuth
// declares as `any`: typed here by what the tests read and call.
type Authorize = (credentials: Record<string, string>, req: { headers: Record<string, string> }) => Promise<User | null>;
const optionsOf = (provider: (typeof authOptions.providers)[number]) =>
    provider.options as { id?: string; authorize?: Authorize } | undefined;
const emailCode = authOptions.providers.find(p => optionsOf(p)?.id === "email-code")!;
// The request as NextAuth hands it to `authorize`: its headers as a plain
// object. The address of the connection is on it the way `server.js` writes it.
const authorize = (credentials: Record<string, string>, headers: Record<string, string> = { "x-movienest-peer-address": "203.0.113.7" }) =>
    optionsOf(emailCode)!.authorize!(credentials, { headers });

// A test hands a callback only the arguments it reads: they are typed by what
// the tests pass, not by everything NextAuth would.
type SignInArgs  = { user: { id: string; email?: string }; account: object; profile?: object; credentials?: object };
type JwtArgs     = { token: Partial<JWT>; user?: { id: string }; account?: object; trigger?: string; isNewUser?: boolean; session?: object };
type SessionArgs = { session: object; token: Partial<JWT> };
const signInCallback  = authOptions.callbacks!.signIn! as (args: SignInArgs) => Promise<boolean | string>;
const jwtCallback     = authOptions.callbacks!.jwt! as (args: JwtArgs) => Promise<JWT>;
const sessionCallback = authOptions.callbacks!.session! as (args: SessionArgs) => Promise<Session>;
const signOutEvent    = authOptions.events!.signOut! as (args: { token: Partial<JWT> | null }) => Promise<void>;

const GOOGLE_ACCOUNT = { provider: "google", providerAccountId: "google-sub-123", type: "oauth" as const };
// The cookies the browser sent with the request the callback runs in.
const browserSends = (...names: string[]) =>
    vi.mocked(cookies, { partial: true }).mockResolvedValue({ getAll: () => names.map((name) => ({ name, value: "some-token-value" })) });
const EMAIL_ACCOUNT  = { provider: "email-code", providerAccountId: "u1", type: "credentials" };
const CHROME_ON_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// What Google actually hands back with the account on a sign-in.
const GOOGLE_TOKENS = {
    access_token: "ya29.access",
    id_token:     "eyJ.id.token",
    expires_at:   1790000000,
    token_type:   "Bearer",
    scope:        "openid email profile",
};
// The whole of what may be stored for it.
const LINK_ONLY = { type: "oauth", provider: "google", providerAccountId: "google-sub-123" };

beforeAll(() => { vi.stubEnv("NEXTAUTH_SECRET", "test-secret-32-chars-long-enough!"); });
afterAll(() => { vi.unstubAllEnvs(); });

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(allow).mockResolvedValue(true);
    db.account.findUnique.mockResolvedValue(null);
    db.account.create.mockResolvedValue({});
    db.user.findUnique.mockResolvedValue(null);
    db.user.update.mockResolvedValue({});
    vi.mocked(createSession).mockResolvedValue({ id: "sess_1", expiresAt: new Date("2027-01-01T00:00:00Z") });
    vi.mocked(checkSession).mockResolvedValue({ status: "valid" });
    vi.mocked(revokeSession).mockResolvedValue(true);
    vi.mocked(cleanupExpiredSessionsIfDue).mockResolvedValue(undefined);
    vi.mocked(headers, { partial: true }).mockResolvedValue(new Headers({ "user-agent": CHROME_ON_WINDOWS }));
    // A browser that is not signed in: only what a Google round trip leaves.
    browserSends("next-auth.csrf-token", "next-auth.callback-url", "next-auth.state", "next-auth.pkce.code_verifier");
});

describe("sign-in providers", () => {
    it("are exactly the emailed code and Google - there is no password provider", () => {
        const ids = authOptions.providers.map(p => optionsOf(p)?.id ?? p.id).sort();

        expect(ids).toEqual(["email-code", "google"]);
    });
});

describe("email-code provider", () => {
    it("is registered", () => {
        expect(emailCode).toBeDefined();
    });

    it("{ email, code } redeems by code and returns the user", async () => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: true, user: { id: "u1", email: "a@example.com" } });

        const user = await authorize({ email: "a@example.com", code: "123456" });

        expect(user).toEqual({ id: "u1", email: "a@example.com" });
        expect(redeemEmailSignInByCode).toHaveBeenCalledWith("a@example.com", "123456");
        expect(redeemEmailSignInByToken).not.toHaveBeenCalled();
    });

    it("{ token } redeems by link token and returns the user", async () => {
        vi.mocked(redeemEmailSignInByToken).mockResolvedValue({ ok: true, user: { id: "u1", email: "a@example.com" } });

        const user = await authorize({ token: "link-token" });

        expect(user).toEqual({ id: "u1", email: "a@example.com" });
        expect(redeemEmailSignInByToken).toHaveBeenCalledWith("link-token");
        expect(redeemEmailSignInByCode).not.toHaveBeenCalled();
    });

    it.each([
        ["invalid", "EmailCodeInvalid"],
        ["expired", "EmailCodeExpired"],
        ["locked",  "EmailCodeLocked"],
    ] as const)("code refused as %s → error %s, no session", async (reason, message) => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason });

        await expect(authorize({ email: "a@example.com", code: "123456" })).rejects.toThrow(message);
    });

    it.each([
        ["invalid", "EmailLinkInvalid"],
        ["expired", "EmailLinkExpired"],
    ] as const)("link refused as %s → error %s, no session", async (reason, message) => {
        vi.mocked(redeemEmailSignInByToken).mockResolvedValue({ ok: false, reason });

        await expect(authorize({ token: "link-token" })).rejects.toThrow(message);
    });

    it("missing credentials are treated as a wrong code, not as a crash", async () => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason: "invalid" });

        await expect(authorize({})).rejects.toThrow("EmailCodeInvalid");
        expect(redeemEmailSignInByCode).toHaveBeenCalledWith("", "");
    });

    it("a pending Google sign-in is handed to the link step once the mailbox is proven", async () => {
        const user = { id: "u1", email: "a@example.com" };
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: true, user });

        await authorize({ email: "a@example.com", code: "123456", googleLink: "pending-token" });

        expect(linkPendingGoogleAccount).toHaveBeenCalledWith(user, "pending-token");
    });

    it("the emailed link path hands a pending Google sign-in over too", async () => {
        const user = { id: "u1", email: "a@example.com" };
        vi.mocked(redeemEmailSignInByToken).mockResolvedValue({ ok: true, user });

        await authorize({ token: "link-token", googleLink: "pending-token" });

        expect(linkPendingGoogleAccount).toHaveBeenCalledWith(user, "pending-token");
    });

    it("nothing is linked when the code was refused", async () => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason: "invalid" });

        await expect(authorize({ email: "a@example.com", code: "000000", googleLink: "pending-token" }))
            .rejects.toThrow("EmailCodeInvalid");
        expect(linkPendingGoogleAccount).not.toHaveBeenCalled();
    });

    it("per-IP limit exceeded: refused before anything is redeemed", async () => {
        vi.mocked(allow).mockResolvedValue(false);

        await expect(authorize({ email: "a@example.com", code: "123456" })).rejects.toThrow("RateLimit");
        expect(allow).toHaveBeenCalledWith({ scope: "email-signin:redeem:ip", id: "203.0.113.7" }, 20, 15 * 60 * 1000);
        expect(redeemEmailSignInByCode).not.toHaveBeenCalled();
    });
});

// ── What may leave `authorize` ───────────────────────────────────────────────
//
// NextAuth copies the message of whatever `authorize` throws into its answer
// to the browser. So the message is one of a closed list of names, and
// anything else - a limit that cannot be checked, a database that does not
// answer - becomes the one neutral name "SignInUnavailable". Nobody is
// signed in. (The same through NextAuth's own handler, down to the bytes of
// the HTTP answer: nextauth-credentials-errors.test.ts.)

describe("email-code provider - when the sign-in cannot be checked", () => {
    const INTERNALS = "Can't reach database server at `db.internal.example:5432` (SELECT * FROM \"EmailSignIn\" WHERE \"emailNormalized\" = 'a@example.com')";
    const databaseDown = () => Object.assign(new Error(INTERNALS), { name: "PrismaClientInitializationError", code: "P1001" });

    let logged: MockInstance<typeof console.error>;
    beforeEach(() => { logged = vi.spyOn(console, "error").mockImplementation(() => {}); });
    afterEach(() => { logged.mockRestore(); });

    async function refusal(run: Promise<unknown>): Promise<Error> {
        const error = await run.then(() => null, (e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        return error as Error;
    }

    function expectNothingInternal(error: Error) {
        expect(error.message).toBe("SignInUnavailable");
        const said = logged.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
        for (const inside of ["db.internal.example", "5432", "SELECT", "EmailSignIn", "a@example.com", "203.0.113.7", "123456", "link-token"]) {
            expect(error.message).not.toContain(inside);
            expect(said).not.toContain(inside);
        }
        return said;
    }

    it("the limit cannot be checked: refused as 'SignInUnavailable' before anything is redeemed", async () => {
        vi.mocked(allow).mockRejectedValue(Object.assign(new Error("Rate limit store unavailable: consume"), {
            name:  "RateLimitUnavailableError",
            cause: databaseDown(),
        }));

        const error = await refusal(authorize({ email: "a@example.com", code: "123456" }));

        expect(expectNothingInternal(error)).toContain("RateLimitUnavailableError");
        expect(redeemEmailSignInByCode).not.toHaveBeenCalled();
        expect(linkPendingGoogleAccount).not.toHaveBeenCalled();
    });

    it("the database fails while the code is checked: 'SignInUnavailable', not the database's own words", async () => {
        vi.mocked(redeemEmailSignInByCode).mockRejectedValue(databaseDown());

        const error = await refusal(authorize({ email: "a@example.com", code: "123456", googleLink: "pending-token" }));

        // Class and code are logged; the message, with the address in it, is not.
        expect(expectNothingInternal(error)).toContain("PrismaClientInitializationError P1001");
        expect(linkPendingGoogleAccount).not.toHaveBeenCalled();
    });

    it("the same for the link", async () => {
        vi.mocked(redeemEmailSignInByToken).mockRejectedValue(databaseDown());

        expectNothingInternal(await refusal(authorize({ token: "link-token" })));
    });

    it("something nobody planned for (not even an Error) is 'SignInUnavailable' as well", async () => {
        vi.mocked(redeemEmailSignInByCode).mockRejectedValue("a bare string with db.internal.example in it");

        expectNothingInternal(await refusal(authorize({ email: "a@example.com", code: "123456" })));
    });

    it("the caller's address cannot be worked out (the app was not started through server.js): 'SignInUnavailable', the limit is not even asked", async () => {
        const error = await refusal(authorize({ email: "a@example.com", code: "123456" }, {}));

        expect(error.message).toBe("SignInUnavailable");
        expect(allow).not.toHaveBeenCalled();
        expect(redeemEmailSignInByCode).not.toHaveBeenCalled();
        const said = logged.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
        expect(said).toContain("[auth] email sign-in could not be checked: ClientAddressUnavailableError");
    });

    it("headers a client can send do not decide whose limit is counted - only the address of the connection does", async () => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason: "invalid" });

        await refusal(authorize({ email: "a@example.com", code: "000000" }, {
            "x-movienest-peer-address": "203.0.113.7",
            "x-forwarded-for":          "198.51.100.1, 198.51.100.2",
            "x-real-ip":                "198.51.100.3",
            "forwarded":                "for=198.51.100.4",
            "cf-connecting-ip":         "198.51.100.5",
            "true-client-ip":           "198.51.100.6",
            "x-movienest-client-ip":    "198.51.100.7",
        }));

        expect(allow).toHaveBeenCalledWith({ scope: "email-signin:redeem:ip", id: "203.0.113.7" }, 20, 15 * 60 * 1000);
    });

    it("an IPv6 caller is counted by its /64, an IPv4 caller written as IPv6 by its IPv4 address", async () => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason: "invalid" });

        await refusal(authorize({ email: "a@example.com", code: "000000" }, { "x-movienest-peer-address": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }));
        await refusal(authorize({ email: "a@example.com", code: "000000" }, { "x-movienest-peer-address": "::ffff:203.0.113.7" }));

        expect(vi.mocked(allow).mock.calls.map((call) => (call[0] as { id: string }).id)).toEqual(["2001:db8:1:2::/64", "203.0.113.7"]);
    });

    it("the refusals the form knows keep their own names - a wrong code is not 'unavailable'", async () => {
        vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason: "invalid" });
        await expect(authorize({ email: "a@example.com", code: "000000" })).rejects.toThrow("EmailCodeInvalid");

        vi.mocked(allow).mockResolvedValue(false);
        await expect(authorize({ email: "a@example.com", code: "000000" })).rejects.toThrow("RateLimit");

        expect(logged).not.toHaveBeenCalled();
    });

    it("every name that can leave is one of the closed list", async () => {
        const names = new Set<string>();
        const collect = async (run: Promise<unknown>) => { names.add((await refusal(run)).message); };

        for (const reason of ["invalid", "expired", "locked"] as const) {
            vi.mocked(redeemEmailSignInByCode).mockResolvedValue({ ok: false, reason });
            await collect(authorize({ email: "a@example.com", code: "000000" }));
            vi.mocked(redeemEmailSignInByToken).mockResolvedValue({ ok: false, reason });
            await collect(authorize({ token: "link-token" }));
        }
        vi.mocked(redeemEmailSignInByCode).mockRejectedValue(databaseDown());
        await collect(authorize({ email: "a@example.com", code: "000000" }));
        vi.mocked(allow).mockResolvedValue(false);
        await collect(authorize({ email: "a@example.com", code: "000000" }));

        expect([...names].sort()).toEqual([
            "EmailCodeExpired", "EmailCodeInvalid", "EmailCodeLocked",
            "EmailLinkExpired", "EmailLinkInvalid",
            "RateLimit", "SignInUnavailable",
        ]);
    });
});

// ── Google sign-in: who may join an existing account ─────────────────────────

/** A Google sign-in, as NextAuth hands it to the signIn callback: the profile Google returned, for that address. */
const google = (profile: Record<string, unknown>, email = profile.email as string) =>
    signInCallback({ user: { id: "google-profile-id", email }, account: GOOGLE_ACCOUNT, profile });

describe("Google signIn callback", () => {
    // What the callback selects from an existing user row.
    const existing = { id: "user_existing", emailVerified: new Date("2025-06-01T00:00:00Z") };

    it("email not verified by Google: refused", async () => {
        expect(await google({ email: "me@gmail.com", email_verified: false })).toBe(false);
    });

    it("known Google account (matched by sub): allowed without looking at the email", async () => {
        db.account.findUnique.mockResolvedValue({ id: "acc_1", userId: "user_existing" });

        expect(await google({ email: "whatever@yahoo.example", email_verified: true })).toBe(true);
        expect(db.account.findUnique).toHaveBeenCalledWith({
            where: { provider_providerAccountId: { provider: "google", providerAccountId: "google-sub-123" } },
        });
        expect(db.user.findUnique).not.toHaveBeenCalled();
        expect(reserveEmail).not.toHaveBeenCalled();
    });

    it("no account for the address yet: allowed (a new account is created)", async () => {
        expect(await google({ email: "new@gmail.com", email_verified: true })).toBe(true);
        expect(db.account.create).not.toHaveBeenCalled();
        expect(reserveEmail).not.toHaveBeenCalled();
    });

    // ── address Google hosts: joins the account that already exists ──────────

    it("Gmail address with an existing account: joins it - same row, same id", async () => {
        db.user.findUnique.mockResolvedValueOnce(existing);
        const user = { id: "google-profile-id", email: "me@gmail.com" };

        const result = await signInCallback({ user, account: GOOGLE_ACCOUNT, profile: { email: "me@gmail.com", email_verified: true } });

        expect(result).toBe(true);
        expect(db.account.create.mock.calls[0][0].data).toEqual({ userId: "user_existing", ...LINK_ONLY });
        // The session is issued for the existing account, not for a new one.
        expect(user.id).toBe("user_existing");
        expect(db.user.create).not.toHaveBeenCalled();
        expect(reserveEmail).not.toHaveBeenCalled();
    });

    it("Workspace address (hd matches) with an existing account: joins it", async () => {
        db.user.findUnique.mockResolvedValueOnce(existing);

        const result = await google({ email: "me@company.example", email_verified: true, hd: "company.example" });

        expect(result).toBe(true);
        expect(db.account.create).toHaveBeenCalled();
        expect(reserveEmail).not.toHaveBeenCalled();
    });

    it("joining stores the link only - none of the tokens Google returned", async () => {
        db.user.findUnique.mockResolvedValueOnce(existing);

        await signInCallback({
            user:    { id: "google-profile-id", email: "me@gmail.com" },
            account: { ...GOOGLE_ACCOUNT, ...GOOGLE_TOKENS },
            profile: { email: "me@gmail.com", email_verified: true },
        });

        expect(db.account.create).toHaveBeenCalledTimes(1);
        expect(db.account.create.mock.calls[0][0]).toEqual({ data: { userId: "user_existing", ...LINK_ONLY } });
    });

    it("joining writes nothing to the user row except a missing emailVerified", async () => {
        db.user.findUnique.mockResolvedValueOnce(existing);

        await google({ email: "me@gmail.com", email_verified: true });

        expect(db.user.update).toHaveBeenCalledTimes(1);
        expect(db.user.update.mock.calls[0][0]).toEqual({
            where: { id: "user_existing" },
            data:  { emailVerified: existing.emailVerified },   // unchanged value
        });
    });

    it("an account whose address was never confirmed: joined and marked confirmed", async () => {
        db.user.findUnique.mockResolvedValueOnce({ ...existing, emailVerified: null });

        const result = await google({ email: "me@gmail.com", email_verified: true });

        expect(result).toBe(true);
        const update = db.user.update.mock.calls[0][0];
        expect(Object.keys(update.data)).toEqual(["emailVerified"]);
        expect(update.data.emailVerified).toBeInstanceOf(Date);
    });

    it("existing account is also found under another Gmail spelling of the same mailbox", async () => {
        db.user.findUnique
            .mockResolvedValueOnce(null)        // exact address
            .mockResolvedValueOnce(existing);   // normalized

        const user = { id: "google-profile-id", email: "j.doe@gmail.com" };
        const result = await signInCallback({ user, account: GOOGLE_ACCOUNT, profile: { email: "j.doe@gmail.com", email_verified: true } });

        expect(result).toBe(true);
        expect(db.user.findUnique).toHaveBeenLastCalledWith({
            where:  { emailNormalized: "jdoe@gmail.com" },
            select: { id: true, emailVerified: true },
        });
        expect(user.id).toBe("user_existing");
    });

    // ── address Google does not host: prove it with the emailed code first ───

    function expectConfirmationRedirect(result: boolean | string, email: string) {
        expect(typeof result).toBe("string");
        const url = new URL(result as string, "http://localhost");
        expect(url.pathname).toBe("/login");
        expect(url.searchParams.get("email")).toBe(email);
        // The token names THIS Google account and only works for THIS mailbox.
        const token = url.searchParams.get("googleLink")!;
        expect(verifyGooglePendingToken(token, email)).toBe("google-sub-123");
        expect(verifyGooglePendingToken(token, "other@yahoo.example")).toBeNull();
    }

    it("external address, first sign-in, no account yet: sent to confirm - NO account is created on Google's word", async () => {
        const result = await google({ email: "me@yahoo.example", email_verified: true });

        expectConfirmationRedirect(result, "me@yahoo.example");
        expect(db.user.findUnique).not.toHaveBeenCalled();
        expect(db.account.create).not.toHaveBeenCalled();
    });

    it("external address matching an existing account: sent to confirm - not joined", async () => {
        db.user.findUnique.mockResolvedValue(existing);

        const result = await google({ email: "me@yahoo.example", email_verified: true });

        expectConfirmationRedirect(result, "me@yahoo.example");
        expect(db.account.create).not.toHaveBeenCalled();
        expect(db.user.update).not.toHaveBeenCalled();
    });

    it("Workspace-looking address whose hd does not match: treated as external", async () => {
        const result = await google({ email: "me@other.example", email_verified: true, hd: "company.example" });

        expectConfirmationRedirect(result, "me@other.example");
    });

    it("external address whose Google account is already linked (sub known): signs in at once", async () => {
        db.account.findUnique.mockResolvedValue({ id: "acc_1", userId: "user_existing" });

        expect(await google({ email: "me@yahoo.example", email_verified: true })).toBe(true);
    });
});

// NextAuth's own callback takes the user named inside the session cookie -
// decoded only, the registry is not asked - and links a Google account it
// has not seen to that user. The callback stops that before NextAuth gets
// there: with a session cookie in the request, nothing is processed.
describe("Google signIn callback - the browser still carries a session cookie", () => {
    const nothingTouched = () => {
        expect(db.account.findUnique).not.toHaveBeenCalled();
        expect(db.user.findUnique).not.toHaveBeenCalled();
        expect(db.user.update).not.toHaveBeenCalled();
        expect(db.account.create).not.toHaveBeenCalled();
        expect(db.$transaction).not.toHaveBeenCalled();
    };

    it.each([
        ["the plain cookie (http)",                     ["next-auth.session-token"]],
        ["the __Secure- cookie (https)",                ["__Secure-next-auth.session-token"]],
        ["a cookie split into chunks",                  ["next-auth.session-token.0", "next-auth.session-token.1"]],
        ["a __Secure- cookie split into chunks",        ["__Secure-next-auth.session-token.0", "__Secure-next-auth.session-token.1"]],
        ["only one leftover chunk",                     ["next-auth.session-token.1"]],
        // NextAuth reads its token from every cookie whose name STARTS WITH
        // the session cookie's name - so a token moved into a renamed
        // cookie is still a session for it, and must be one for the guard.
        ["a renamed cookie: non-numeric suffix",        ["next-auth.session-token.x"]],
        ["a renamed cookie: something appended",        ["next-auth.session-token-copy"]],
        ["a renamed cookie under the https start",      ["__Secure-next-auth.session-token.backup"]],
    ])("%s + a Google account nobody has seen: not processed - sent to /session-expired, nothing read, nothing written", async (_name, names) => {
        browserSends("next-auth.csrf-token", "next-auth.state", ...names);

        expect(await google({ email: "attacker@gmail.com", email_verified: true })).toBe("/session-expired");
        nothingTouched();
    });

    it("the answer is a string, never true - that is what makes NextAuth stop before it looks at the cookie", async () => {
        browserSends("next-auth.session-token");

        const answer = await google({ email: "attacker@gmail.com", email_verified: true });

        expect(typeof answer).toBe("string");
        expect(answer).toBe(SESSION_EXPIRED_PATH);
    });

    it("nothing is decoded and the registry is not asked here: a revoked, expired, sid-less or foreign token is all the same cookie", async () => {
        browserSends("next-auth.session-token");

        await google({ email: "attacker@gmail.com", email_verified: true });

        expect(checkSession).not.toHaveBeenCalled();
        expect(createSession).not.toHaveBeenCalled();
    });

    it("the same for a Google account that is already linked: the cookie is dealt with first, nothing is looked up", async () => {
        browserSends("__Secure-next-auth.session-token");
        db.account.findUnique.mockResolvedValue({ id: "acc_1", userId: "user_existing" });

        expect(await google({ email: "me@gmail.com", email_verified: true })).toBe("/session-expired");
        nothingTouched();
    });

    it("a Gmail address that has an account: NOT joined while a session cookie is around", async () => {
        browserSends("next-auth.session-token");
        db.user.findUnique.mockResolvedValue({ id: "user_existing", emailVerified: null });

        expect(await google({ email: "me@gmail.com", email_verified: true })).toBe("/session-expired");
        nothingTouched();
    });

    it("an external address: no pending-Google token is issued either", async () => {
        browserSends("next-auth.session-token");

        const answer = await google({ email: "someone@example.org", email_verified: true });

        expect(answer).toBe("/session-expired");
        expect(String(answer)).not.toContain("googleLink");
    });

    it("comes before every other check - also before 'email not verified by Google'", async () => {
        browserSends("next-auth.session-token");

        expect(await google({ email: "me@gmail.com", email_verified: false })).toBe("/session-expired");
    });

    it("a Google profile without an email does not slip past it", async () => {
        browserSends("next-auth.session-token");

        expect(await signInCallback({ user: { id: "google-profile-id" }, account: GOOGLE_ACCOUNT, profile: { email_verified: true } })).toBe("/session-expired");
    });

    it("the cookies cannot be read: the sign-in fails - 'could not look' is not 'there is none'", async () => {
        vi.mocked(cookies).mockRejectedValue(new Error("cookies() was called outside a request scope"));
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});

        expect(await google({ email: "new@gmail.com", email_verified: true })).toBe("/login?error=SignInUnavailable");
        nothingTouched();
        expect(logged).toHaveBeenCalledTimes(1);
        logged.mockRestore();
    });
});

describe("Google signIn callback - no session cookie in the browser", () => {
    it("a session cookie with an empty value is no cookie: Google sign-in goes ahead", async () => {
        vi.mocked(cookies, { partial: true }).mockResolvedValue({ getAll: () => [{ name: "next-auth.session-token", value: "" }] });

        expect(await google({ email: "new@gmail.com", email_verified: true })).toBe(true);
    });

    it("other cookies - also ones whose names only resemble it - do not stop it", async () => {
        browserSends("next-auth.csrf-token", "next-auth.callback-url", "next-auth.state", "next-auth.pkce.code_verifier", "my-next-auth.session-token", "session-token", "theme");

        expect(await google({ email: "new@gmail.com", email_verified: true })).toBe(true);
    });

    it("after the old cookie was cleared, the same Google account signs in normally", async () => {
        browserSends("next-auth.session-token");
        expect(await google({ email: "new@gmail.com", email_verified: true })).toBe("/session-expired");

        browserSends("next-auth.csrf-token");       // /session-expired removed the cookie
        expect(await google({ email: "new@gmail.com", email_verified: true })).toBe(true);
    });
});

describe("signIn callback - the emailed code and link are not affected", () => {
    it("signing in by code in a browser that carries a session cookie: allowed as before, the cookies are not even read", async () => {
        browserSends("next-auth.session-token");
        vi.mocked(cookies).mockClear();

        expect(await signInCallback({ user: { id: "u1", email: "me@example.com" }, account: EMAIL_ACCOUNT, credentials: { email: "me@example.com", code: "123456" } })).toBe(true);
        expect(cookies).not.toHaveBeenCalled();
    });
});

describe("adapter", () => {
    // NextAuth takes the types of these two from a package that is not
    // installed (`@auth/core`), so without a type here they are `any`.
    const linkAccount = authOptions.adapter!.linkAccount as (account: AdapterAccount) => Promise<void>;
    const createUser  = authOptions.adapter!.createUser as (user: Omit<AdapterUser, "id">) => Promise<AdapterUser>;

    it("linkAccount stores the link only - Google's tokens are not kept", async () => {
        await linkAccount({ userId: "user_new", ...GOOGLE_ACCOUNT, ...GOOGLE_TOKENS });

        expect(db.account.create).toHaveBeenCalledTimes(1);
        expect(db.account.create.mock.calls[0][0]).toEqual({ data: { userId: "user_new", ...LINK_ONLY } });
    });

    it("linkAccount keeps the Google account id (sub) exactly as given", async () => {
        await linkAccount({ userId: "user_new", ...GOOGLE_ACCOUNT, providerAccountId: "108123456789012345678", ...GOOGLE_TOKENS });

        expect(db.account.create.mock.calls[0][0].data.providerAccountId).toBe("108123456789012345678");
    });

    it("createUser fills in the canonical address and marks the email proven", async () => {
        db.user.create.mockResolvedValue({ id: "user_new" });

        await createUser({ email: "J.Doe+films@gmail.com", name: "J", image: null, emailVerified: null });

        const data = db.user.create.mock.calls[0][0].data;
        expect(data.email).toBe("J.Doe+films@gmail.com");
        expect(data.emailNormalized).toBe("jdoe@gmail.com");
        expect(data.emailVerified).toBeInstanceOf(Date);
    });
});

// ── sign-in: one registry row, its id in the token ───────────────────────────

describe("jwt callback - sign-in", () => {
    beforeEach(() => {
        db.user.findUnique.mockResolvedValue({ nickname: "nick" });
    });

    it("creates exactly one session and puts its id, the account id and the nickname into the token", async () => {
        const token = await jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT, trigger: "signIn" });

        expect(token).toEqual({ id: "u1", sid: "sess_1", nickname: "nick" });
        expect(createSession).toHaveBeenCalledTimes(1);
        expect(db.user.findUnique).toHaveBeenCalledWith({ where: { id: "u1" }, select: { nickname: true } });
    });

    it("the session is created for the signed-in account, with the browser's User-Agent for its two device words", async () => {
        await jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT, trigger: "signIn" });

        expect(createSession).toHaveBeenCalledWith("u1", CHROME_ON_WINDOWS);
    });

    it.each([
        ["the 6-digit code or the emailed link (one provider)", EMAIL_ACCOUNT,  "signIn"],
        ["Google, an account seen before",                      GOOGLE_ACCOUNT, "signIn"],
        ["Google, a brand-new account",                         GOOGLE_ACCOUNT, "signUp"],
    ])("every way in creates one session: %s", async (_name, account, trigger) => {
        const token = await jwtCallback({ token: {}, user: { id: "u1" }, account, trigger, isNewUser: trigger === "signUp" });

        expect(createSession).toHaveBeenCalledTimes(1);
        expect(token.sid).toBe("sess_1");
    });

    it("Google joining an existing account: the session belongs to that existing account", async () => {
        // The signIn callback has already replaced the profile id with the
        // existing user's id by the time jwt runs (see the Google tests above).
        await jwtCallback({ token: {}, user: { id: "user_existing" }, account: GOOGLE_ACCOUNT, trigger: "signIn" });

        expect(createSession).toHaveBeenCalledWith("user_existing", CHROME_ON_WINDOWS);
    });

    it("two sign-ins are two sessions with different ids", async () => {
        vi.mocked(createSession)
            .mockResolvedValueOnce({ id: "sess_a", expiresAt: new Date() })
            .mockResolvedValueOnce({ id: "sess_b", expiresAt: new Date() });

        const first  = await jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT, trigger: "signIn" });
        const second = await jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT, trigger: "signIn" });

        expect([first.sid, second.sid]).toEqual(["sess_a", "sess_b"]);
    });

    it.each([
        ["the request has no User-Agent", () => vi.mocked(headers).mockResolvedValue(new Headers())],
        ["the request headers cannot be read", () => vi.mocked(headers).mockRejectedValue(new Error("outside a request"))],
    ])("%s: the sign-in still works, the device is simply unknown", async (_name, arrange) => {
        arrange();

        const token = await jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT, trigger: "signIn" });

        expect(token.sid).toBe("sess_1");
        expect(createSession).toHaveBeenCalledWith("u1", null);
    });

    it("the account cannot be found: the sign-in fails and no session is created", async () => {
        db.user.findUnique.mockResolvedValue(null);

        await expect(jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT })).rejects.toThrow(/user not found/);
        expect(createSession).not.toHaveBeenCalled();
    });

    it("the session cannot be stored: the sign-in fails - no token without a session is handed out", async () => {
        vi.mocked(createSession).mockRejectedValue(new Error("Session store unavailable: create"));

        await expect(jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT })).rejects.toThrow(/Session store unavailable/);
    });

    it("nothing about a password is written into the token", async () => {
        const token = await jwtCallback({ token: {}, user: { id: "u1" }, account: EMAIL_ACCOUNT, trigger: "signIn" });

        expect(Object.keys(token).sort()).toEqual(["id", "nickname", "sid"]);
    });
});

// ── later reads of the token: nothing is created, nothing is decided ─────────

describe("jwt callback - refreshing the token", () => {
    it("returns the token as it is, creates no session and reads no database", async () => {
        const token = { id: "u1", sid: "sess_1", nickname: "nick" };

        expect(await jwtCallback({ token })).toBe(token);
        expect(createSession).not.toHaveBeenCalled();
        expect(db.user.findUnique).not.toHaveBeenCalled();
    });

    it("twenty refreshes in a row: still one session, the same id", async () => {
        let token: JWT = { id: "u1", sid: "sess_1", nickname: "nick" };

        for (let i = 0; i < 20; i++) token = await jwtCallback({ token });

        expect(token.sid).toBe("sess_1");
        expect(createSession).not.toHaveBeenCalled();
    });

    it("a nickname update from the client is applied and creates no session", async () => {
        const token = await jwtCallback({
            token:   { id: "u1", sid: "sess_1", nickname: "old" },
            trigger: "update",
            session: { nickname: "new" },
        });

        expect(token).toEqual({ id: "u1", sid: "sess_1", nickname: "new" });
        expect(createSession).not.toHaveBeenCalled();
    });

    it.each([
        ["too long",                { nickname: "n".repeat(31) }],
        ["a disallowed character",  { nickname: "<b>new</b>" }],
        ["a number",                { nickname: 7 }],
        ["an object",               { nickname: { toString: "new" } }],
        ["no nickname in it",       { name: "new" }],
    ])("a client update that is not a nickname leaves the token as it was: %s", async (_name, session) => {
        const token = await jwtCallback({ token: { id: "u1", sid: "sess_1", nickname: "old" }, trigger: "update", session });

        expect(token).toEqual({ id: "u1", sid: "sess_1", nickname: "old" });
    });

    it("a client update with null clears the nickname", async () => {
        const token = await jwtCallback({ token: { id: "u1", sid: "sess_1", nickname: "old" }, trigger: "update", session: { nickname: null } });

        expect(token.nickname).toBeNull();
    });

    it("a client update cannot change the session id or the account id", async () => {
        const token = await jwtCallback({
            token:   { id: "u1", sid: "sess_1", nickname: "old" },
            trigger: "update",
            session: { nickname: "new", sid: "sess_of_someone_else", id: "u2" },
        });

        expect(token.sid).toBe("sess_1");
        expect(token.id).toBe("u1");
    });

    it("a token from before the registry (no sid) passes through here untouched - it is refused in the session callback", async () => {
        const token = { id: "u1", nickname: "nick", pwd: "stamp-from-the-password-days" };

        expect(await jwtCallback({ token })).toBe(token);
        expect(createSession).not.toHaveBeenCalled();
    });
});

// ── every read of the session: the registry decides ──────────────────────────

describe("session callback", () => {
    const session = () => ({ user: { name: null, email: "a@example.com", image: null }, expires: "2027-01-01T00:00:00.000Z" });
    const token   = { id: "u1", sid: "sess_1", nickname: "nick", email: "a@example.com" };

    it("asks the registry with the session id and the account id from the token", async () => {
        await sessionCallback({ session: session(), token });

        expect(checkSession).toHaveBeenCalledTimes(1);
        expect(checkSession).toHaveBeenCalledWith("sess_1", "u1");
    });

    it("valid: the session carries the account id and the nickname", async () => {
        const result = await sessionCallback({ session: session(), token });

        expect(result.user).toEqual({ name: null, email: "a@example.com", image: null, id: "u1", nickname: "nick" });
    });

    it("valid: the session id is NOT part of what is handed out", async () => {
        const result = await sessionCallback({ session: session(), token });

        expect(JSON.stringify(result)).not.toContain("sess_1");
        expect(Object.keys(result).sort()).toEqual(["expires", "user"]);
        expect(Object.keys(result.user).sort()).toEqual(["email", "id", "image", "name", "nickname"]);
    });

    it.each(["missing", "wrong_user", "expired", "idle", "malformed"] as const)(
        "the registry says the session has ended (%s): turned away with SessionRevokedError",
        async (reason) => {
            vi.mocked(checkSession).mockResolvedValue({ status: "invalid", reason });

            await expect(sessionCallback({ session: session(), token })).rejects.toBeInstanceOf(SessionRevokedError);
        },
    );

    it("a token issued before the registry (no sid) is refused - without the database being asked", async () => {
        const actual = await vi.importActual<typeof import("@/lib/auth/sessions")>("@/lib/auth/sessions");
        vi.mocked(checkSession).mockImplementation(actual.checkSession);
        const legacy = { id: "u1", nickname: "nick", pwd: "stamp-from-the-password-days" };

        await expect(sessionCallback({ session: session(), token: legacy })).rejects.toBeInstanceOf(SessionRevokedError);
        expect(db.user.findUnique).not.toHaveBeenCalled();
    });

    it("a token with no account id is refused the same way", async () => {
        const actual = await vi.importActual<typeof import("@/lib/auth/sessions")>("@/lib/auth/sessions");
        vi.mocked(checkSession).mockImplementation(actual.checkSession);

        await expect(sessionCallback({ session: session(), token: { sid: "sess_1" } })).rejects.toBeInstanceOf(SessionRevokedError);
    });

    it("the registry cannot be asked: nobody is signed in - an empty session, and NO error (a throw would make NextAuth delete a valid cookie)", async () => {
        vi.mocked(checkSession).mockResolvedValue({ status: "unavailable" });

        const result = await sessionCallback({ session: session(), token });

        expect(result).toEqual({});
        // What every caller tests for:
        expect(result?.user?.id).toBeUndefined();
    });

    it("the answer is never remembered: every read asks again, and a revocation shows on the next one", async () => {
        vi.mocked(checkSession)
            .mockResolvedValueOnce({ status: "valid" })
            .mockResolvedValueOnce({ status: "invalid", reason: "missing" });

        expect((await sessionCallback({ session: session(), token })).user.id).toBe("u1");
        await expect(sessionCallback({ session: session(), token })).rejects.toBeInstanceOf(SessionRevokedError);
        expect(checkSession).toHaveBeenCalledTimes(2);
    });

    it("unavailable, then the database is back: the very same token is accepted again", async () => {
        vi.mocked(checkSession)
            .mockResolvedValueOnce({ status: "unavailable" })
            .mockResolvedValueOnce({ status: "valid" });

        expect(await sessionCallback({ session: session(), token })).toEqual({});
        expect((await sessionCallback({ session: session(), token })).user.id).toBe("u1");
    });

    it("a valid read triggers the cleanup of ended sessions without waiting for it", async () => {
        vi.mocked(cleanupExpiredSessionsIfDue).mockReturnValue(new Promise(() => {}));   // never finishes

        const result = await sessionCallback({ session: session(), token });

        expect(result.user.id).toBe("u1");
        expect(cleanupExpiredSessionsIfDue).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["ended",       { status: "invalid", reason: "expired" } as const],
        ["unavailable", { status: "unavailable" } as const],
    ])("a read of an %s session triggers no cleanup", async (_name, check) => {
        vi.mocked(checkSession).mockResolvedValue(check);

        await sessionCallback({ session: session(), token }).catch(() => {});

        expect(cleanupExpiredSessionsIfDue).not.toHaveBeenCalled();
    });
});

// ── NextAuth's own sign-out: a second line only ──────────────────────────────

describe("signOut event", () => {
    it("ends the session named in the token, for the account named in the token", async () => {
        await signOutEvent({ token: { id: "u1", sid: "sess_1" } });

        expect(revokeSession).toHaveBeenCalledWith("u1", "sess_1");
    });

    it.each([
        ["a token from before the registry", { id: "u1" }],
        ["no token at all",                  null],
    ])("%s: nothing to end", async (_name, token) => {
        await signOutEvent({ token });

        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("a failure is not hidden here (NextAuth swallows it - which is why Log out does not rely on this event)", async () => {
        vi.mocked(revokeSession).mockRejectedValue(new Error("Session store unavailable: revoke"));

        await expect(signOutEvent({ token: { id: "u1", sid: "sess_1" } })).rejects.toThrow(/unavailable/);
    });
});

describe("pages", () => {
    it("sign-in and errors go to /login; the built-in sign-out page is replaced by the app", () => {
        expect(authOptions.pages).toEqual({ signIn: "/login", error: "/login", signOut: "/nest" });
    });
});

describe("logger", () => {
    const logError = authOptions.logger!.error! as (code: string, metadata: unknown) => void;

    it("a session being turned away is not written to the error log", () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});

        logError("JWT_SESSION_ERROR", new SessionRevokedError("missing"));
        logError("JWT_SESSION_ERROR", { error: new SessionRevokedError("expired") });

        expect(error).not.toHaveBeenCalled();
        error.mockRestore();
    });

    it("any other failure is: its kind and the name of an OAuth refusal, never the rest of its text", () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const failure = (name: string, message: string, code?: string) => Object.assign(new Error(message), { name, code });

        logError("JWT_SESSION_ERROR", failure("JWEDecryptionFailed", "decryption operation failed"));
        logError("SIGN_OUT_EVENT_ERROR", new SessionStoreUnavailableError("revoke", failure("PrismaClientKnownRequestError", "Can't reach db.internal.example:5432", "P1001")));
        logError("OAUTH_CALLBACK_HANDLER_ERROR", new SessionStoreUnavailableError("create", new Error("no answer from the database in 3000 ms")));
        logError("OAUTH_CALLBACK_ERROR", { error: failure("OAuthCallbackError", "invalid_client (Unauthorized)"), providerId: "google" });
        logError("OAUTH_CALLBACK_ERROR", { error: failure("OAuthCallbackError", "state mismatch, expected abc, got def"), providerId: "google" });

        expect(error.mock.calls).toEqual([
            ["[next-auth][error][JWT_SESSION_ERROR]: JWEDecryptionFailed"],
            ["[next-auth][error][SIGN_OUT_EVENT_ERROR]: SessionStoreUnavailableError < PrismaClientKnownRequestError P1001 - the database server cannot be reached"],
            ["[next-auth][error][OAUTH_CALLBACK_HANDLER_ERROR]: SessionStoreUnavailableError < Error - timed out: no answer from the database"],
            ["[next-auth][error][OAUTH_CALLBACK_ERROR] invalid_client: OAuthCallbackError"],
            ["[next-auth][error][OAUTH_CALLBACK_ERROR]: OAuthCallbackError"],
        ]);
        error.mockRestore();
    });
});
