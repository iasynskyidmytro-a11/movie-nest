import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/request-security", () => ({
    isSameOrigin:      vi.fn(),
    forbiddenResponse: vi.fn(() => new Response('{"error":"Forbidden"}', { status: 403 })),
}));
// The limiter's two questions are answered by the test; how several answers
// become one waiting time (`latestRetryAfterMs`) is the real code. The real
// limiter under a moving clock: email-signin-request-limits.test.ts.
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => ({ trust: "none" }),
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
    consume: vi.fn(),
    consumeReturnable: vi.fn(),
    peek:    vi.fn(),
}));
vi.mock("@/lib/auth/email-signin", () => ({
    requestEmailSignIn: vi.fn(),
}));

import * as route from "@/app/api/email-signin/request/route";
import { isSameOrigin } from "@/lib/request-security";
import { consume, consumeReturnable, peek } from "@/lib/rate-limit";
import { requestEmailSignIn } from "@/lib/auth/email-signin";

const { POST } = route;

const MIN  = 60 * 1000;
const HOUR = 60 * MIN;
const IP_KEY      = { scope: "email-signin:request:ip", id: "127.0.0.1" };
const ADDRESS_KEY = { scope: "email-signin:request:email", id: "user@example.com" };
type Key = { scope: string; id: string };
const isIpKey = (key: Key) => key.scope === "email-signin:request:ip";

// The answer when a limit could not be checked or the caller's address is not known.
const UNAVAILABLE = {
    error: "Sign-in by email is temporarily unavailable. Please try again later.",
    code:  "sign_in_unavailable",
};

const OPEN    = { allowed: true, retryAfterMs: 0 };
const refused = (retryAfterMs: number | null) => ({ allowed: false, retryAfterMs });

/**
 * Like a browser's request: the body's size is announced. The address of the
 * connection is on it the way `server.js` writes it (the real rules of
 * `lib/client-ip.ts` apply; nothing stands in front of the app here).
 */
function makeRequest(body: unknown | string, { announceLength = true, headers = {} as Record<string, string>, stamped = true } = {}) {
    const payload = typeof body === "string" ? body : JSON.stringify(body);
    return new Request("http://localhost:3000/api/email-signin/request", {
        method:  "POST",
        headers: {
            "Content-Type": "application/json",
            ...(announceLength ? { "Content-Length": String(Buffer.byteLength(payload)) } : {}),
            ...(stamped ? { "x-movienest-peer-address": "127.0.0.1" } : {}),
            ...headers,
        },
        body: payload,
    });
}

/** The right to give the address's request back, as the limiter hands it out with a counted request. */
const giveBack = vi.fn(async (): Promise<"given_back" | "not_given_back"> => "given_back");

/** What each limit answers: to the counting question and to the non-counting one. */
function limits(answers: { ip?: ReturnType<typeof refused>; address?: ReturnType<typeof refused> }) {
    const answer = async (key: Key) =>
        isIpKey(key) ? answers.ip ?? OPEN : answers.address ?? OPEN;
    vi.mocked(consume).mockImplementation(answer);
    vi.mocked(peek).mockImplementation(answer);
    // The limit of the address is asked in its returnable form: the same
    // question, put to the same stand-in - with the right when it counted.
    vi.mocked(consumeReturnable).mockImplementation(async (key, limit, windowMs) => {
        const verdict = await consume(key, limit, windowMs);
        return { verdict, count: null, windowEndsAt: null, giveBack: verdict.allowed ? giveBack : null };
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isSameOrigin).mockReturnValue(true);
    limits({});
    vi.mocked(requestEmailSignIn).mockResolvedValue({ ok: true });
});

describe("POST /api/email-signin/request", () => {

    it("exposes POST only — a GET can neither send an email nor sign anyone in", () => {
        expect(Object.keys(route)).toEqual(["POST"]);
    });

    it("cross-origin request: returns 403 and sends nothing", async () => {
        vi.mocked(isSameOrigin).mockReturnValue(false);

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(403);
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it("limits: 10 per hour per IP, 5 per hour per normalized address", async () => {
        await POST(makeRequest({ email: "J.Doe+tag@Gmail.com" }));

        expect(consume).toHaveBeenCalledWith(IP_KEY, 10, HOUR);
        expect(consume).toHaveBeenCalledWith({ scope: "email-signin:request:email", id: "jdoe@gmail.com" }, 5, HOUR);
    });

    it.each([
        ["no email",          {}],
        ["null email",        { email: null }],
        ["number",            { email: 42 }],
        ["empty",             { email: "" }],
        ["no @",              { email: "not-an-email" }],
        ["with a space",      { email: "a b@example.com" }],
        ["longer than 254",   { email: `${"x".repeat(250)}@example.com` }],
        // Read as a mail header, each of these names another recipient than
        // the mailbox it would be counted and stored under (every such form:
        // email-address.test.ts).
        ["a list",            { email: "alice+,bob@gmail.com" }],
        ["a display name",    { email: "alice+<bob@gmail.com" }],
        ["a group",           { email: "alice+:bob@gmail.com" }],
        ["a comment",         { email: "bob@example.com(1)" }],
        ["two addresses",     { email: "alice@example.com,bob@example.com" }],
        ["an array",          { email: ["alice@example.com"] }],
        ["a body that is null",      "null"],
        ["a body that is no object", "42"],
        ["malformed JSON",           "{"],
        ["an empty body",            ""],
    ])("invalid request (%s): 400, counted by the per-IP limit and by nothing else, nothing is sent", async (_label, body) => {
        const res = await POST(makeRequest(body));

        expect(res.status).toBe(400);
        expect(vi.mocked(consume).mock.calls).toEqual([[IP_KEY, 10, HOUR]]);
        expect(consumeReturnable).not.toHaveBeenCalled();
        expect(peek).not.toHaveBeenCalled();
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it.each([
        ["announced",               true],
        ["without Content-Length",  false],
    ])("a body of up to 16 KB is read, one byte more is refused (%s)", async (_label, announceLength) => {
        const body = (bytes: number) => {
            const start = '{"email":"user@example.com","pad":"';
            return `${start}${"x".repeat(bytes - start.length - 2)}"}`;
        };

        expect((await POST(makeRequest(body(16 * 1024), { announceLength }))).status).toBe(200);
        expect(requestEmailSignIn).toHaveBeenCalledTimes(1);
        expect((await POST(makeRequest(body(16 * 1024 + 1), { announceLength }))).status).toBe(400);
        expect(requestEmailSignIn).toHaveBeenCalledTimes(1);
    });

    it("a body without an end and without Content-Length is not read to the end: 400 as soon as it is over the cap, and the rest is let go", async () => {
        let sent = 0;
        const cancelled = vi.fn();
        const request = new Request("http://localhost:3000/api/email-signin/request", {
            method:  "POST",
            headers: { "x-movienest-peer-address": "127.0.0.1" },
            body:    new ReadableStream<Uint8Array>({
                pull(controller) { sent += 1024; controller.enqueue(new Uint8Array(1024).fill(32)); },
                cancel: cancelled,
            }),
            duplex: "half",
        } as RequestInit);

        expect((await POST(request)).status).toBe(400);

        expect(sent).toBeLessThanOrEqual(20 * 1024);
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(consume).toHaveBeenCalledTimes(1);
    });

    it("an international address is accepted, and its domain is counted in one form", async () => {
        expect((await POST(makeRequest({ email: "user@xn--e1aybc.example" }))).status).toBe(200);

        expect(consume).toHaveBeenCalledWith({ scope: "email-signin:request:email", id: "user@xn--e1aybc.example" }, 5, HOUR);
        expect(vi.mocked(requestEmailSignIn).mock.calls[0][0]).toBe("user@тест.example");
    });

    it("valid address: returns 200 { ok: true } with no hint whether an account exists", async () => {
        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ ok: true });
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(requestEmailSignIn).toHaveBeenCalledWith("user@example.com", "http://localhost:3000", null);
    });

    it("passes a same-site return address through", async () => {
        await POST(makeRequest({ email: "user@example.com", callbackUrl: "/settings/delete-account?token=abc" }));

        expect(vi.mocked(requestEmailSignIn).mock.calls[0][2]).toBe("/settings/delete-account?token=abc");
    });

    it.each([
        "https://evil.example/",
        "//evil.example",
        "/\\evil.example",
        "javascript:alert(1)",
    ])("drops an off-site return address %j instead of emailing it", async (callbackUrl) => {
        await POST(makeRequest({ email: "user@example.com", callbackUrl }));

        expect(vi.mocked(requestEmailSignIn).mock.calls[0][2]).toBeNull();
    });

    it("email could not be sent: returns 502, not a false success", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue({ ok: false, reason: "mail_failed", outcome: "uncertain", recipientNeverSent: false });

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(502);
    });

    it("unexpected failure: returns a generic 500 without internals", async () => {
        vi.mocked(requestEmailSignIn).mockRejectedValue(new Error("connection reset — internal detail"));

        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const text = await res.text();

        expect(res.status).toBe(500);
        expect(text).not.toContain("internal detail");
    });
});

describe("POST /api/email-signin/request - refused by a request limit", () => {

    it("per-IP limit: 429 with the waiting time in Retry-After and in the body; nothing is sent", async () => {
        limits({ ip: refused(23 * MIN) });

        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const body = await res.json();

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBe("1380");
        expect(body).toEqual({
            error:             "Too many sign-in emails were requested. You can request another one in 23 minutes.",
            code:              "too_many_emails",
            retryAfterSeconds: 1380,
        });
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it("per-IP limit: the address is only looked at - its counter is not used up", async () => {
        limits({ ip: refused(5 * MIN) });

        await POST(makeRequest({ email: "user@example.com" }));

        expect(consume).toHaveBeenCalledTimes(1);
        expect(consume).toHaveBeenCalledWith(IP_KEY, 10, HOUR);
        expect(peek).toHaveBeenCalledWith(ADDRESS_KEY, 5);
    });

    it("per-address limit: 429 with the waiting time; nothing is sent", async () => {
        limits({ address: refused(40 * MIN) });

        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const body = await res.json();

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBe("2400");
        expect(body.error).toContain("in 40 minutes.");
        expect(body.retryAfterSeconds).toBe(2400);
        // The other limit is asked without counting anything.
        expect(peek).toHaveBeenCalledWith(IP_KEY, 10);
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it("both limits closed, the address for longer: the later time is named", async () => {
        limits({ ip: refused(5 * MIN), address: refused(40 * MIN) });

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.headers.get("Retry-After")).toBe("2400");
        expect((await res.json()).error).toContain("in 40 minutes");
    });

    it("both limits closed, the IP for longer: the later time is named", async () => {
        limits({ ip: refused(50 * MIN), address: refused(10 * MIN) });

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.headers.get("Retry-After")).toBe("3000");
        expect((await res.json()).error).toContain("in 50 minutes");
    });

    it("the same text whichever limit it was - the reason is not given away", async () => {
        limits({ ip: refused(7 * MIN) });
        const byIp = await (await POST(makeRequest({ email: "user@example.com" }))).json();
        limits({ address: refused(7 * MIN) });
        const byAddress = await (await POST(makeRequest({ email: "user@example.com" }))).json();

        expect(byAddress).toEqual(byIp);
    });

    it("the answer does not depend on the address having an account: nothing account-related is asked", async () => {
        limits({ address: refused(12 * MIN) });

        const known   = await POST(makeRequest({ email: "user@example.com" }));
        const unknown = await POST(makeRequest({ email: "nobody-at-all@example.org" }));

        expect(await unknown.json()).toEqual(await known.json());
        expect(unknown.headers.get("Retry-After")).toBe(known.headers.get("Retry-After"));
        // The only thing behind this route that reads accounts is never reached.
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it.each([
        ["1 ms left",             1,                 "1",    "in 1 minute"],
        ["exactly one second",    1000,              "1",    "in 1 minute"],
        ["a moment over one s",   1001,              "2",    "in 1 minute"],
        ["exactly one minute",    MIN,               "60",   "in 1 minute"],
        ["a moment over one min", MIN + 1,           "61",   "in 2 minutes"],
        ["22 min 0.5 s",          22 * MIN + 500,    "1321", "in 23 minutes"],
        ["the whole hour",        HOUR,              "3600", "in 60 minutes"],
    ])("rounds up, never down (%s)", async (_label, ms, header, phrase) => {
        limits({ address: refused(ms) });

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.headers.get("Retry-After")).toBe(header);
        expect((await res.json()).error).toContain(`${phrase}.`);
    });

    it("a limit that cannot tell its time: no Retry-After, no number, no invented minutes", async () => {
        limits({ address: refused(null) });

        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const body = await res.json();

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(body).toEqual({
            error: "Too many sign-in emails were requested. Please try again later.",
            code:  "too_many_emails",
        });
        expect(JSON.stringify(body)).not.toMatch(/\d/);
    });

    it("one of two closed limits cannot tell its time: still no number (the known part alone would be too early)", async () => {
        limits({ ip: refused(5 * MIN), address: refused(null) });

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.headers.get("Retry-After")).toBeNull();
        expect((await res.json()).retryAfterSeconds).toBeUndefined();
    });

    it.each([
        ["malformed JSON",          "{",                                  true],
        ["no address in it",        JSON.stringify({ callbackUrl: "/" }), true],
        ["an invalid address",      JSON.stringify({ email: "nope" }),    true],
        ["a list",                  JSON.stringify({ email: "alice+,bob@gmail.com" }), true],
        ["no announced size",       JSON.stringify({ email: "user@example.com" }), false],
        ["larger than a real one",  JSON.stringify({ email: "user@example.com", pad: "x".repeat(5000) }), true],
    ])("per-IP limit and a body that names no usable address (%s): still 429, with the IP's own time", async (_label, payload, announceLength) => {
        limits({ ip: refused(9 * MIN), address: refused(55 * MIN) });

        const res = await POST(makeRequest(payload, { announceLength }));

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBe("540");
        expect(peek).not.toHaveBeenCalled();
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });
});

describe("POST /api/email-signin/request - address locked after too many wrong codes", () => {

    it("429 with its own text and the time until a new code can be requested", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue({ ok: false, reason: "locked", retryAt: new Date(Date.now() + 23 * MIN) });

        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const body = await res.json();

        expect(res.status).toBe(429);
        expect(body.code).toBe("too_many_wrong_codes");
        expect(body.error).toBe("Too many wrong codes were entered for this address. You can request a new code in 23 minutes.");
        expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(22 * 60);
        expect(Number(res.headers.get("Retry-After"))).toBeLessThanOrEqual(23 * 60);
        expect(body.retryAfterSeconds).toBe(Number(res.headers.get("Retry-After")));
    });

    it("this very request used up a request limit that lasts longer: the later time is named", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue({ ok: false, reason: "locked", retryAt: new Date(Date.now() + 10 * MIN) });
        vi.mocked(peek).mockImplementation(async (key: Key) => (isIpKey(key) ? OPEN : refused(45 * MIN)));

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.headers.get("Retry-After")).toBe("2700");
        expect((await res.json()).error).toBe("Too many wrong codes were entered for this address. You can request a new code in 45 minutes.");
    });

    it.each([
        ["no time given",    undefined],
        ["a time already past", new Date(Date.now() - 1000)],
    ])("without a usable time (%s): the explanation, no number", async (_label, retryAt) => {
        vi.mocked(requestEmailSignIn).mockResolvedValue({ ok: false, reason: "locked", ...(retryAt ? { retryAt } : {}) });

        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const body = await res.json();

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(body).toEqual({
            error: "Too many wrong codes were entered for this address. Please try again later.",
            code:  "too_many_wrong_codes",
        });
    });

    it("a request refused by a request limit does not ask about the lock at all (no database work for refused requests)", async () => {
        limits({ address: refused(3 * MIN) });

        await POST(makeRequest({ email: "user@example.com" }));

        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });
});

// The store of the limits did not answer (`RateLimitUnavailableError`). No
// email may be sent without both limits having counted the request - and
// the answer is 503, not 429: no limit was found exceeded.

describe("POST /api/email-signin/request - the limits cannot be checked", () => {
    /** The real error class, with a cause that carries what must never be shown. */
    async function storeDown() {
        const { RateLimitUnavailableError } = await vi.importActual<typeof import("@/lib/rate-limit")>("@/lib/rate-limit");
        return new RateLimitUnavailableError(
            "consume",
            new Error("Can't reach database server at `db.internal.example:5432` (SELECT * FROM \"RateLimitCounter\")"),
        );
    }

    async function expectUnavailable(res: Response) {
        const text = await res.text();
        expect(res.status).toBe(503);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(JSON.parse(text)).toEqual(UNAVAILABLE);
        for (const inside of ["db.internal.example", "5432", "SELECT", "RateLimitCounter", "user@example.com", "127.0.0.1"]) {
            expect(text).not.toContain(inside);
        }
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    }

    it("the per-IP limit cannot be checked: 503, nothing is sent, the address is not even looked at", async () => {
        const down = await storeDown();
        vi.mocked(consume).mockRejectedValue(down);

        await expectUnavailable(await POST(makeRequest({ email: "user@example.com" })));
        expect(consume).toHaveBeenCalledTimes(1);
        expect(consume).toHaveBeenCalledWith(IP_KEY, 10, HOUR);
        expect(peek).not.toHaveBeenCalled();
    });

    it("the per-IP limit counted, the per-address limit cannot be checked: 503 and nothing is sent", async () => {
        const down = await storeDown();
        vi.mocked(consume).mockImplementation(async (key: Key) => {
            if (isIpKey(key)) return OPEN;
            throw down;
        });

        await expectUnavailable(await POST(makeRequest({ email: "user@example.com" })));
        // The request stays counted for the network address - stricter, never looser.
        expect(consume).toHaveBeenCalledTimes(2);
    });

    it("the per-IP limit cannot be asked: 503 also for an unusable request, and its body is not read", async () => {
        vi.mocked(consume).mockRejectedValue(await storeDown());
        const request = makeRequest("{");

        expect((await POST(request)).status).toBe(503);
        expect(request.bodyUsed).toBe(false);
    });

    it("an unusable request is still answered 400 once the per-IP limit has counted it", async () => {
        const res = await POST(makeRequest({ email: "not-an-email" }));

        expect(res.status).toBe(400);
        expect(consume).toHaveBeenCalledTimes(1);
    });

    it("refused by the per-IP limit while the other limit cannot be asked: the refusal stands, its time is 'unknown'", async () => {
        const down = await storeDown();
        limits({ ip: refused(20 * MIN) });
        vi.mocked(peek).mockRejectedValue(down);

        const res  = await POST(makeRequest({ email: "user@example.com" }));
        const body = await res.json();

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(body).toEqual({ error: "Too many sign-in emails were requested. Please try again later.", code: "too_many_emails" });
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it("refused by the per-address limit while the per-IP limit cannot be asked again: 429 without a time, nothing sent", async () => {
        const down = await storeDown();
        limits({ address: refused(20 * MIN) });
        vi.mocked(peek).mockRejectedValue(down);

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect((await res.json()).retryAfterSeconds).toBeUndefined();
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it("something else going wrong is still the old 500 - only a limit that cannot be checked is a 503", async () => {
        vi.mocked(requestEmailSignIn).mockRejectedValue(new Error("boom"));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ error: "Server error. Please try again later." });
        log.mockRestore();
    });
});

describe("POST /api/email-signin/request - whose address the per-IP limit is asked about", () => {
    it("the address of the connection - whatever the request says about itself in its headers", async () => {
        await POST(makeRequest({ email: "user@example.com" }, { headers: {
            "x-forwarded-for":       "198.51.100.1, 198.51.100.2",
            "x-real-ip":             "198.51.100.3",
            "forwarded":             "for=198.51.100.4",
            "cf-connecting-ip":      "198.51.100.5",
            "x-movienest-client-ip": "198.51.100.6",
        } }));

        expect(consume).toHaveBeenCalledWith(IP_KEY, 10, HOUR);
        expect(JSON.stringify(vi.mocked(consume).mock.calls)).not.toContain("198.51.100.");
    });

    it("no address of the connection: 503 - the limiter is not asked at all, nothing is sent, no key is made up", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await POST(makeRequest({ email: "user@example.com" }, { stamped: false, headers: { "x-forwarded-for": "198.51.100.1" } }));

        expect(res.status).toBe(503);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(await res.json()).toEqual(UNAVAILABLE);
        expect(consume).not.toHaveBeenCalled();
        expect(peek).not.toHaveBeenCalled();
        expect(requestEmailSignIn).not.toHaveBeenCalled();
        log.mockRestore();
    });
});

// The address gets its request back in exactly one case: the mail module
// says it is CERTAIN that the mail server was never told the address. What
// the limiter then does with the right: rate-limit.test.ts; the same on a
// real database and with a real mail conversation:
// rate-limit-postgres.test.ts.

describe("POST /api/email-signin/request - a send that failed", () => {
    const FAILED = { error: "We couldn't send the email. Please try again in a few minutes." };
    const failed = (outcome: "not_accepted" | "uncertain", recipientNeverSent: boolean) =>
        ({ ok: false as const, reason: "mail_failed" as const, outcome, recipientNeverSent });

    it("the mail server was certainly never told the address: the address gets its request back - once", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue(failed("not_accepted", true));

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual(FAILED);
        expect(giveBack).toHaveBeenCalledTimes(1);
    });

    it("the right comes from the limit of the ADDRESS and from nowhere else: the per-IP limit is counted the plain way and has nothing to give back", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue(failed("not_accepted", true));

        await POST(makeRequest({ email: "user@example.com" }));

        expect(vi.mocked(consumeReturnable).mock.calls).toEqual([[ADDRESS_KEY, 5, HOUR]]);
        expect(vi.mocked(consume).mock.calls[0]).toEqual([IP_KEY, 10, HOUR]);
        expect(giveBack).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["the mail server refused - the recipient, the sender or the message", failed("not_accepted", false)],
        ["nobody knows whether the email left",                                failed("uncertain", false)],
        ["'not known' is never given back, whatever else is claimed",          failed("uncertain", true)],
    ])("%s: nothing is given back", async (_what, result) => {
        vi.mocked(requestEmailSignIn).mockResolvedValue(result);

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual(FAILED);
        expect(giveBack).not.toHaveBeenCalled();
    });

    it("the answer does not tell the two apart: status, body and headers are the same with and without a give-back", async () => {
        const seen: Array<{ status: number; body: string; headers: string }> = [];
        for (const result of [failed("not_accepted", true), failed("not_accepted", false), failed("uncertain", false)]) {
            vi.mocked(requestEmailSignIn).mockResolvedValue(result);
            const res = await POST(makeRequest({ email: "user@example.com" }));
            seen.push({ status: res.status, body: await res.text(), headers: JSON.stringify([...res.headers.entries()].sort()) });
        }

        expect(seen[1]).toEqual(seen[0]);
        expect(seen[2]).toEqual(seen[0]);
    });

    it("the give-back comes to nothing (its window is over, or the limiter's database does not answer): the same 502", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue(failed("not_accepted", true));
        giveBack.mockResolvedValueOnce("not_given_back");

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual(FAILED);
        expect(giveBack).toHaveBeenCalledTimes(1);                              // asked once, not again
    });

    it("the give-back is finished before the answer goes out", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue(failed("not_accepted", true));
        let finished = false;
        giveBack.mockImplementationOnce(async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            finished = true;
            return "given_back";
        });

        await POST(makeRequest({ email: "user@example.com" }));

        expect(finished).toBe(true);
    });

    it("an email that was sent, a locked address, an unexpected error: none of them is a failed send - nothing is given back", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValueOnce({ ok: true });
        vi.mocked(requestEmailSignIn).mockResolvedValueOnce({ ok: false, reason: "locked", retryAt: new Date(Date.now() + 20 * MIN) });
        vi.mocked(requestEmailSignIn).mockRejectedValueOnce(new Error("the database of the codes is down"));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        const statuses = [];
        for (let i = 0; i < 3; i++) statuses.push((await POST(makeRequest({ email: "user@example.com" }))).status);

        expect(statuses).toEqual([200, 429, 500]);
        expect(giveBack).not.toHaveBeenCalled();
        log.mockRestore();
    });

    it("the site sends no more emails: the answer of a limit that cannot be checked, without a time - and the address gets its request back", async () => {
        vi.mocked(requestEmailSignIn).mockResolvedValue({ ok: false, reason: "mail_closed" });

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(503);
        expect(await res.json()).toEqual(UNAVAILABLE);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(giveBack).toHaveBeenCalledTimes(1);
    });

    it("refused by the address's limit: there is no right at all, and nothing is tried", async () => {
        limits({ address: refused(30 * MIN) });
        vi.mocked(requestEmailSignIn).mockResolvedValue(failed("not_accepted", true));

        const res = await POST(makeRequest({ email: "user@example.com" }));

        expect(res.status).toBe(429);
        expect(requestEmailSignIn).not.toHaveBeenCalled();
        expect(giveBack).not.toHaveBeenCalled();
    });
});
