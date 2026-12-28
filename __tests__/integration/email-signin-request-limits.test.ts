import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import { memoryCounters } from "../helpers/rate-limit-memory";

// The route for a sign-in email together with the REAL in-memory limiter,
// under a clock the test moves. What is checked here is time: how long a
// refusal says it lasts, that it is true, and what happens at its end.
// (Answers of the route to prepared limiter verdicts: email-signin-request.test.ts.)

vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => ({ trust: "none" }),
}));
vi.mock("@/lib/request-security", () => ({ isSameOrigin: () => true }));
vi.mock("@/lib/auth/email-signin", () => ({
    requestEmailSignIn: vi.fn(),
}));

const SEC  = 1000;
const MIN  = 60 * SEC;
const HOUR = 60 * MIN;
const START = Date.UTC(2026, 10, 27, 10, 0, 0);

const HOME   = "203.0.113.7";    // "this" network address
const OTHER  = "198.51.100.20";  // somebody else's

type Answer = { status: number; retryAfter: number | null; body: { error?: string; code?: string; retryAfterSeconds?: number; ok?: boolean } };

let POST: (request: Request) => Promise<Response>;
let requestEmailSignIn: ReturnType<typeof vi.fn>;

/** Moves the clock to `ms` after the start of the test. */
const at = (ms: number) => vi.setSystemTime(START + ms);

async function ask(email: string, ip = HOME, extraHeaders: Record<string, string> = {}): Promise<Answer> {
    const payload = JSON.stringify({ email });
    const res = await POST(new Request("http://localhost:3000/api/email-signin/request", {
        method:  "POST",
        headers: {
            "Content-Type":    "application/json",
            "Content-Length":  String(Buffer.byteLength(payload)),
            // The address of the connection, as `server.js` writes it.
            "x-movienest-peer-address": ip,
            ...extraHeaders,
        },
        body: payload,
    }));
    const header = res.headers.get("Retry-After");
    return { status: res.status, retryAfter: header === null ? null : Number(header), body: await res.json() };
}

/** `count` requests, each for its own address, from one network address. */
async function askForDifferentAddresses(count: number, ip: string, prefix: string) {
    const statuses: number[] = [];
    for (let i = 0; i < count; i++) statuses.push((await ask(`${prefix}${i}@example.com`, ip)).status);
    return statuses;
}

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
    // A limiter with an empty memory for every test (the counters outlive
    // a reload of the module, so they are emptied by hand).
    vi.resetModules();
    (await import("@/lib/rate-limit")).resetRateLimitForTests();
    (await import("@/lib/client-ip")).resetClientIpForTests();
    ({ POST } = await import("@/app/api/email-signin/request/route"));
    requestEmailSignIn = vi.mocked((await import("@/lib/auth/email-signin")).requestEmailSignIn);
    requestEmailSignIn.mockReset();
    requestEmailSignIn.mockResolvedValue({ ok: true });
});

afterEach(() => {
    vi.useRealTimers();
});

describe("sign-in email: 5 per hour for one address", () => {

    it("five are sent; the sixth is refused with what is left of the hour that began with the first", async () => {
        for (const minute of [0, 2, 4, 6, 8]) {
            at(minute * MIN);
            expect((await ask("user@example.com")).status).toBe(200);
        }

        at(10 * MIN);
        const sixth = await ask("user@example.com");

        expect(sixth.status).toBe(429);
        expect(sixth.retryAfter).toBe(50 * 60);
        expect(sixth.body).toEqual({
            error:             "Too many sign-in emails were requested. You can request another one in 50 minutes.",
            code:              "too_many_emails",
            retryAfterSeconds: 50 * 60,
        });
        expect(requestEmailSignIn).toHaveBeenCalledTimes(5);
    });

    it("the same mailbox under another spelling is the same address", async () => {
        for (const spelling of ["j.doe@gmail.com", "jdoe@gmail.com", "J.Doe+a@Gmail.com", "jd.oe@googlemail.com", "JDOE@gmail.com"]) {
            expect((await ask(spelling)).status).toBe(200);
        }

        expect((await ask("j.d.o.e+x@gmail.com")).status).toBe(429);
    });

    it("asking again while refused does not make the wait longer, and the time counts down truthfully", async () => {
        for (let i = 0; i < 5; i++) await ask("user@example.com");

        at(10 * MIN);
        expect((await ask("user@example.com")).retryAfter).toBe(50 * 60);
        at(30 * MIN);
        expect((await ask("user@example.com")).retryAfter).toBe(30 * 60);
        at(59 * MIN + 30 * SEC);
        const late = await ask("user@example.com");
        expect(late.retryAfter).toBe(30);
        expect(late.body.error).toContain("in 1 minute.");
    });

    it("one millisecond before the end: still refused; at the end: sent, and a new hour begins there", async () => {
        for (let i = 0; i < 5; i++) await ask("user@example.com");

        at(HOUR - 1);
        const justBefore = await ask("user@example.com");
        expect(justBefore.status).toBe(429);
        expect(justBefore.retryAfter).toBe(1);          // 1 ms, rounded up to a whole second

        at(HOUR);
        expect((await ask("user@example.com")).status).toBe(200);

        // The new hour started at that request: four more, then refused
        // until one hour after IT - not after the old window.
        for (let i = 0; i < 4; i++) expect((await ask("user@example.com")).status).toBe(200);
        at(HOUR + 15 * MIN);
        const again = await ask("user@example.com");
        expect(again.status).toBe(429);
        expect(again.retryAfter).toBe(45 * 60);
    });

    it("waiting exactly as long as the refusal said is enough", async () => {
        for (let i = 0; i < 5; i++) await ask("user@example.com");
        at(17 * MIN + 123);
        const refused = await ask("user@example.com");
        expect(refused.status).toBe(429);

        at(17 * MIN + 123 + refused.retryAfter! * SEC);

        expect((await ask("user@example.com")).status).toBe(200);
    });

    it("another address is not held back by it", async () => {
        for (let i = 0; i < 5; i++) await ask("user@example.com");
        expect((await ask("user@example.com")).status).toBe(429);

        expect((await ask("somebody-else@example.com")).status).toBe(200);
    });

    it("the limit is on the address, whoever asks: a different network address is refused too, with the same time", async () => {
        for (let i = 0; i < 5; i++) await ask("user@example.com", HOME);
        at(12 * MIN);

        const here  = await ask("user@example.com", HOME);
        const there = await ask("user@example.com", OTHER);

        expect(there).toEqual(here);
        expect(there.retryAfter).toBe(48 * 60);
    });
});

describe("sign-in email: 10 per hour from one network address", () => {

    it("ten go through; the eleventh is refused although its address is new, with what is left of that hour", async () => {
        expect(await askForDifferentAddresses(10, HOME, "a")).toEqual(Array(10).fill(200));

        at(25 * MIN);
        const eleventh = await ask("fresh@example.com");

        expect(eleventh.status).toBe(429);
        expect(eleventh.retryAfter).toBe(35 * 60);
        expect(eleventh.body.error).toContain("in 35 minutes.");
        expect(requestEmailSignIn).toHaveBeenCalledTimes(10);
    });

    it("a request refused here does not use up the address it names", async () => {
        await askForDifferentAddresses(10, HOME, "a");
        for (let i = 0; i < 3; i++) expect((await ask("fresh@example.com")).status).toBe(429);

        // The hour is over: the address still has all five of its own.
        at(HOUR);
        const statuses: number[] = [];
        for (let i = 0; i < 6; i++) statuses.push((await ask("fresh@example.com")).status);

        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it("another network address is not held back by it", async () => {
        await askForDifferentAddresses(10, HOME, "a");
        expect((await ask("fresh@example.com", HOME)).status).toBe(429);

        expect((await ask("fresh@example.com", OTHER)).status).toBe(200);
    });

    it("unchanged: a request refused by the address limit still counts for the network address", async () => {
        for (let i = 0; i < 5; i++) await ask("user@example.com");           // 5 sent
        for (let i = 0; i < 5; i++) await ask("user@example.com");           // 5 refused by the address - counted here

        const fresh = await ask("fresh@example.com");

        expect(fresh.status).toBe(429);
        expect(requestEmailSignIn).toHaveBeenCalledTimes(5);
    });
});

describe("sign-in email: closed by both limits at once", () => {

    it("the address is closed for longer: that later time is named, whichever limit refuses first", async () => {
        // This network address: 9 requests at 0:00 (its hour ends at 1:00).
        await askForDifferentAddresses(9, HOME, "a");
        // The address: 5 requests from elsewhere at 0:20 (its hour ends at 1:20).
        at(20 * MIN);
        for (let i = 0; i < 5; i++) await ask("user@example.com", OTHER);

        // 0:30 - the tenth request from here: counted here, refused by the address.
        at(30 * MIN);
        const refusedByAddress = await ask("user@example.com");
        expect(refusedByAddress.status).toBe(429);
        expect(refusedByAddress.retryAfter).toBe(50 * 60);

        // 0:31 - now this network address is full as well and refuses first
        // (29 minutes left), but a request goes through only at 1:20.
        at(31 * MIN);
        const refusedByIp = await ask("user@example.com");
        expect(refusedByIp.status).toBe(429);
        expect(refusedByIp.retryAfter).toBe(49 * 60);
        expect(refusedByIp.body.error).toContain("in 49 minutes.");
    });

    it("and that later time is true: a moment before it the request is refused, at it the email is sent", async () => {
        await askForDifferentAddresses(9, HOME, "a");
        at(20 * MIN);
        for (let i = 0; i < 5; i++) await ask("user@example.com", OTHER);
        at(30 * MIN);
        const refused = await ask("user@example.com");
        const opensAt = 30 * MIN + refused.retryAfter! * SEC;
        expect(opensAt).toBe(80 * MIN);

        // 1:05 - the network address has opened again, the address has not.
        at(65 * MIN);
        expect((await ask("user@example.com")).status).toBe(429);
        at(opensAt - 1);
        expect((await ask("user@example.com")).status).toBe(429);

        at(opensAt);
        expect((await ask("user@example.com")).status).toBe(200);
    });

    it("the network address is closed for longer: that later time is named", async () => {
        // The address: 5 requests from elsewhere at 0:00 (ends 1:00).
        for (let i = 0; i < 5; i++) await ask("user@example.com", OTHER);
        // This network address: 10 requests at 0:30 (ends 1:30).
        at(30 * MIN);
        await askForDifferentAddresses(10, HOME, "a");

        at(40 * MIN);
        const refused = await ask("user@example.com");

        expect(refused.status).toBe(429);
        expect(refused.retryAfter).toBe(50 * 60);        // 1:30, not 1:00
    });

    it("only the network address is closed: its own time, the open address adds nothing", async () => {
        await askForDifferentAddresses(10, HOME, "a");
        at(45 * MIN);

        expect((await ask("user@example.com")).retryAfter).toBe(15 * 60);
    });
});

describe("sign-in email: nothing about accounts can be read from a refusal", () => {

    it("two addresses asked in the same rhythm get the same answers, step for step", async () => {
        // The route itself knows nothing about accounts: the one thing behind it that
        // does, `requestEmailSignIn`, is replaced here and answers "sent" for both. So this
        // shows that the ROUTE and the limits treat any two addresses alike. That an account
        // makes no difference where accounts are read is shown there:
        // `__tests__/unit/email-signin.test.ts` and, on a real database,
        // `__tests__/postgres/rate-limit-postgres.test.ts`.
        const run = async (email: string, ip: string) => {
            const seen: Answer[] = [];
            for (const minute of [0, 1, 2, 3, 4, 5, 30, 59]) {
                at(minute * MIN);
                seen.push(await ask(email, ip));
            }
            return seen;
        };

        const withAccount    = await run("owner@example.com", HOME);
        const withoutAccount = await run("nobody@example.org", OTHER);

        expect(withoutAccount).toEqual(withAccount);
        expect(withAccount.map((a) => a.status)).toEqual([200, 200, 200, 200, 200, 429, 429, 429]);
    });

    it("a refused request sends nothing and reaches nothing that reads the database", async () => {
        for (let i = 0; i < 5; i++) await ask("user@example.com");
        requestEmailSignIn.mockClear();

        for (let i = 0; i < 4; i++) await ask("user@example.com");

        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });
});

describe("sign-in email: address locked after too many wrong codes", () => {

    it("the lock's own end is named", async () => {
        requestEmailSignIn.mockResolvedValue({ ok: false, reason: "locked", retryAt: new Date(START + 18 * MIN + 1) });

        at(8 * MIN);
        const locked = await ask("user@example.com");

        expect(locked.status).toBe(429);
        expect(locked.body.code).toBe("too_many_wrong_codes");
        expect(locked.retryAfter).toBe(10 * 60 + 1);     // 10 min and 1 ms, rounded up
        expect(locked.body.error).toContain("in 11 minutes.");
    });

    it("the request that met the lock was the address's fifth: the address limit lasts longer, so its end is named", async () => {
        for (const minute of [0, 2, 4, 6]) {
            at(minute * MIN);
            await ask("user@example.com");
        }
        requestEmailSignIn.mockResolvedValue({ ok: false, reason: "locked", retryAt: new Date(START + 18 * MIN) });

        at(8 * MIN);
        const locked = await ask("user@example.com");

        expect(locked.body.code).toBe("too_many_wrong_codes");
        expect(locked.retryAfter).toBe(52 * 60);         // 1:00, the end of the address's hour
        expect(locked.body.error).toContain("in 52 minutes.");
    });
});

// The limit per network address counts the address of the CONNECTION (as
// `server.js` writes it onto the request) - nothing a client can put into a
// header. Here nothing stands in front of the app; a trusted proxy and an
// entry point with a secret are covered in __tests__/unit/client-ip.test.ts
// and, on a real database, in rate-limit-postgres.test.ts.

describe("sign-in email: the network address cannot be chosen by the caller", () => {
    const FORGERIES: Array<(n: number) => Record<string, string>> = [
        (n) => ({ "x-forwarded-for": `198.51.100.${n}` }),
        (n) => ({ "x-forwarded-for": `198.51.100.${n}, 198.51.100.${n + 100}` }),
        (n) => ({ "x-real-ip": `198.51.100.${n}` }),
        (n) => ({ "forwarded": `for=198.51.100.${n}` }),
        (n) => ({ "cf-connecting-ip": `198.51.100.${n}` }),
        (n) => ({ "true-client-ip": `198.51.100.${n}` }),
        (n) => ({ "x-movienest-client-ip": `198.51.100.${n}` }),
        (n) => ({ "x-movienest-client-ip": `198.51.100.${n}`, "x-movienest-entry-secret": "a-guess-at-the-secret-0123456789-0123456789" }),
    ];

    it("eleven requests, each naming another address in another header: the limit of ten still holds", async () => {
        const statuses: number[] = [];
        for (let i = 0; i < 11; i++) {
            statuses.push((await ask(`forger${i}@example.com`, HOME, FORGERIES[i % FORGERIES.length](i + 1))).status);
        }

        expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
        expect(statuses[10]).toBe(429);
    });

    it("every kind of forgery at once changes nothing either", async () => {
        const all = (n: number) => FORGERIES.reduce<Record<string, string>>((headers, forge) => ({ ...headers, ...forge(n) }), {});
        for (let i = 0; i < 10; i++) expect((await ask(`all${i}@example.com`, HOME, all(i + 1))).status).toBe(200);

        const eleventh = await ask("all-eleven@example.com", HOME, all(50));
        expect(eleventh.status).toBe(429);
        expect(eleventh.retryAfter).toBe(60 * 60);
    });

    it("naming somebody else's address does not use up THEIR limit", async () => {
        // The forger fills its own limit while pointing at OTHER in every header.
        for (let i = 0; i < 10; i++) {
            await ask(`blame${i}@example.com`, HOME, { "x-forwarded-for": OTHER, "x-real-ip": OTHER, "cf-connecting-ip": OTHER, "x-movienest-client-ip": OTHER });
        }
        expect((await ask("blame-eleven@example.com", HOME, { "x-forwarded-for": OTHER })).status).toBe(429);

        // OTHER has all ten of its own.
        expect(await askForDifferentAddresses(10, OTHER, "untouched")).toEqual(Array(10).fill(200));
        expect((await ask("untouched-eleven@example.com", OTHER)).status).toBe(429);
    });

    it("thirty requests at the same moment from one connection address, all with forged headers: exactly ten pass", async () => {
        const statuses = await Promise.all(Array.from({ length: 30 }, (_unused, i) =>
            ask(`burst${i}@example.com`, HOME, { "x-forwarded-for": `198.51.100.${i + 1}` }).then((answer) => answer.status)));

        expect(statuses.filter((status) => status === 200)).toHaveLength(10);
        expect(statuses.filter((status) => status === 429)).toHaveLength(20);
    });
});

describe("sign-in email: what counts as one network address", () => {
    it("IPv6: changing the address inside one /64 does not buy a new limit", async () => {
        for (let i = 0; i < 10; i++) {
            expect((await ask(`v6-${i}@example.com`, `2001:db8:1:2:${(i + 1).toString(16)}::${(i * 7 + 1).toString(16)}`)).status).toBe(200);
        }

        expect((await ask("v6-eleven@example.com", "2001:db8:1:2:ffff:ffff:ffff:ffff")).status).toBe(429);
        expect((await ask("v6-twelve@example.com", "2001:DB8:1:2::1")).status).toBe(429);              // another spelling
        expect((await ask("v6-thirteen@example.com", "[2001:db8:1:2::2]")).status).toBe(429);
    });

    it("IPv6: the neighbouring /64 is somebody else", async () => {
        for (let i = 0; i < 10; i++) await ask(`v6a-${i}@example.com`, "2001:db8:1:2::1");
        expect((await ask("v6a-eleven@example.com", "2001:db8:1:2::1")).status).toBe(429);

        expect((await ask("v6b@example.com", "2001:db8:1:3::1")).status).toBe(200);
    });

    it("an IPv4 address written as IPv6 is that IPv4 address - one limit, not two", async () => {
        for (let i = 0; i < 5; i++) await ask(`mapped${i}@example.com`, "203.0.113.7");
        for (let i = 5; i < 10; i++) await ask(`mapped${i}@example.com`, "::ffff:203.0.113.7");

        expect((await ask("mapped-eleven@example.com", "203.0.113.7")).status).toBe(429);
        expect((await ask("mapped-twelve@example.com", "::ffff:203.0.113.7")).status).toBe(429);
        expect((await ask("mapped-thirteen@example.com", "::FFFF:CB00:7107")).status).toBe(429);
    });
});

describe("sign-in email: no trustworthy network address", () => {
    const UNAVAILABLE = {
        error: "Sign-in by email is temporarily unavailable. Please try again later.",
        code:  "sign_in_unavailable",
    };
    let logged: MockInstance<typeof console.error>;
    beforeEach(() => { logged = vi.spyOn(console, "error").mockImplementation(() => {}); });
    afterEach(() => { logged.mockRestore(); });

    it.each([
        ["no address of the connection (not started through server.js)", ""],
        ["something that is not an address",                              "unknown"],
        ["two values",                                                    "203.0.113.7, 198.51.100.20"],
        ["an address with a port",                                        "203.0.113.7:8080"],
        ["4 000 characters of junk",                                      "9".repeat(4000)],
    ])("%s: 503, nothing is sent", async (_what, stamp) => {
        const answer = await ask("user@example.com", stamp, { "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.7" });

        expect(answer.status).toBe(503);
        expect(answer.retryAfter).toBeNull();
        expect(answer.body).toEqual(UNAVAILABLE);
        expect(requestEmailSignIn).not.toHaveBeenCalled();
    });

    it("no counter is made for such a request: a hundred of them leave every limit untouched", async () => {
        for (let i = 0; i < 100; i++) await ask("user@example.com", `junk-${i}`, { "x-forwarded-for": HOME });

        const counters = memoryCounters();
        expect(counters.size).toBe(0);
        // The address named in the forged header, and the email address, have all of theirs.
        expect(await askForDifferentAddresses(10, HOME, "after-junk")).toEqual(Array(10).fill(200));
        for (let i = 0; i < 5; i++) expect((await ask("user@example.com", OTHER)).status).toBe(200);
    });

    it("the log names the kind of the problem once - not the junk that was sent, not an address", async () => {
        for (let i = 0; i < 20; i++) await ask("user@example.com", `junk-${i}`, { "x-forwarded-for": HOME });

        const said = logged.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
        expect(logged).toHaveBeenCalledTimes(1);
        expect(said).toContain("[client-ip] the client address cannot be determined (bad-connection-address)");
        expect(said).not.toContain("junk-");
        expect(said).not.toContain(HOME);
        expect(said).not.toContain("user@example.com");
    });
});

// Several providers deliver `name+tag@...` to the mailbox of `name@...`.
// Counted as different addresses, such spellings would let far more than
// five emails into one mailbox. The limit counts them as one - for the
// providers whose own documentation says so (`lib/email-limit-key.ts`).

describe("sign-in email: the limit per address sees one mailbox behind its many names", () => {
    it.each([
        ["Proton",   (i: number) => `victim+${i}@proton.me`],
        ["Proton (the older domain)", (i: number) => `victim+tag${i}@protonmail.com`],
        ["Fastmail", (i: number) => `victim+${i}@fastmail.com`],
        ["Gmail - tags and dots", (i: number) => `v.i.c${".".repeat(i % 2)}tim+${i}@gmail.com`],
        ["Gmail - the domain in look-alike letters", (i: number) => `victim+${i}@${["gmail.com", "ｇmail.com", "gｍail.com", "g\u200bmail.com", "googlemail.com", "ｇooglemail.com", "GMAIL.com"][i]}`],
        ["an international domain", (i: number) => ["victim@тест.example", "victim@xn--e1aybc.example", "victim@ТЕСТ.example", "victim@те\u200bст.example", "victim@те\u00adст.example", "VICTIM@XN--E1AYBC.example", "victim@тес\u2060т.example"][i]],
    ])("%s: five spellings are sent, the sixth is refused - from another network address too", async (_provider, spelling) => {
        for (let i = 0; i < 5; i++) expect((await ask(spelling(i))).status).toBe(200);

        const sixth = await ask(spelling(5));
        expect(sixth.status).toBe(429);
        expect(sixth.body.code).toBe("too_many_emails");
        expect(sixth.retryAfter).toBe(60 * 60);
        expect((await ask(spelling(6), OTHER)).status).toBe(429);
        expect(requestEmailSignIn).toHaveBeenCalledTimes(5);
    });

    it("the address WITHOUT a tag shares that limit", async () => {
        for (let i = 0; i < 5; i++) await ask(`victim+${i}@proton.me`);

        expect((await ask("victim@proton.me", OTHER)).status).toBe(429);
        expect((await ask("VICTIM@Proton.me", OTHER)).status).toBe(429);
    });

    it("what makes one address look like many - a comment, a list, a display name - is no address: 400 until the network address has used up its ten, and the address pays for none", async () => {
        const spellings = [0, 1, 2].flatMap((i) => [`victim@example.com(${i})`, `(${i})victim@example.com`, `victim@example.com,x.${i}`, `x${i}<victim@example.com>`]);
        for (const spelling of spellings.slice(0, 10)) expect((await ask(spelling)).status).toBe(400);
        for (const spelling of spellings.slice(10)) expect((await ask(spelling)).status).toBe(429);
        expect((await ask("victim@example.com")).status).toBe(429);
        expect(requestEmailSignIn).not.toHaveBeenCalled();

        for (let i = 0; i < 5; i++) expect((await ask("victim@example.com", OTHER)).status).toBe(200);
        expect((await ask("victim@example.com", OTHER)).status).toBe(429);
    });

    it("the email is still issued for the address exactly as it was typed - the limit's form is not the account's", async () => {
        await ask("Victim+Shop@proton.me");

        expect(requestEmailSignIn).toHaveBeenCalledTimes(1);
        expect(requestEmailSignIn.mock.calls[0][0]).toBe("Victim+Shop@proton.me");
    });

    it.each([
        ["Outlook.com", "outlook.com"],
        ["a company's own domain", "company.example"],
    ])("%s: no rule of the provider is known, so `+` stays part of the address - each spelling has its own five", async (_what, domain) => {
        const statuses: number[] = [];
        for (let i = 0; i < 8; i++) statuses.push((await ask(`person+${i}@${domain}`)).status);

        expect(statuses).toEqual(Array(8).fill(200));
        // What stops this caller is the limit per network address.
        expect((await ask(`person+8@${domain}`)).status).toBe(200);
        expect((await ask(`person+9@${domain}`)).status).toBe(200);
        expect((await ask(`person+10@${domain}`)).status).toBe(429);
    });

    it("two people at one provider do not share a limit", async () => {
        for (let i = 0; i < 5; i++) await ask(`anna+${i}@proton.me`);
        expect((await ask("anna@proton.me", OTHER)).status).toBe(429);

        expect((await ask("bob@proton.me", OTHER)).status).toBe(200);
        expect((await ask("annab@proton.me", OTHER)).status).toBe(200);
        expect((await ask("anna@fastmail.com", OTHER)).status).toBe(200);
    });
});

describe("sign-in email: the mail server fails", () => {
    const COULD_NOT = { error: "We couldn't send the email. Please try again in a few minutes." };

    it.each([
        ["the mail server did not take the message", "not_accepted"],
        ["nobody knows whether it did",             "uncertain"],
    ])("%s: 502 with the same neutral sentence, no time, nothing about the server", async (_what, outcome) => {
        requestEmailSignIn.mockResolvedValue({ ok: false, reason: "mail_failed", outcome });

        const answer = await ask("user@example.com");

        expect(answer.status).toBe(502);
        expect(answer.retryAfter).toBeNull();
        expect(answer.body).toEqual(COULD_NOT);
    });

    it("an attempt that failed is still counted for the network address - a broken mail server is not hammered", async () => {
        requestEmailSignIn.mockResolvedValue({ ok: false, reason: "mail_failed", outcome: "not_accepted" });

        const statuses = await askForDifferentAddresses(11, HOME, "down");

        expect(statuses.slice(0, 10)).toEqual(Array(10).fill(502));
        expect(statuses[10]).toBe(429);
        expect(requestEmailSignIn).toHaveBeenCalledTimes(10);
    });

    it("when it is not known whether the email left, the attempt stays counted for the address as well - the email may arrive", async () => {
        requestEmailSignIn.mockResolvedValue({ ok: false, reason: "mail_failed", outcome: "uncertain" });
        for (let i = 0; i < 5; i++) expect((await ask("user@example.com", `203.0.113.${10 + i}`)).status).toBe(502);

        requestEmailSignIn.mockResolvedValue({ ok: true });
        const sixth = await ask("user@example.com", OTHER);

        expect(sixth.status).toBe(429);
        expect(requestEmailSignIn).toHaveBeenCalledTimes(5);
    });

    it("nothing is sent a second time by the route: one failed request is one attempt", async () => {
        requestEmailSignIn.mockResolvedValue({ ok: false, reason: "mail_failed", outcome: "uncertain" });

        await ask("user@example.com");

        expect(requestEmailSignIn).toHaveBeenCalledTimes(1);
    });
});

// ── a failed send that is given back ────────────────────────
//
// With the real limiter: what a give-back does to the two limits over time.

describe("sign-in email: the mail server was never told the address", () => {
    const NEVER_SENT = { ok: false, reason: "mail_failed", outcome: "not_accepted", recipientNeverSent: true };

    it("the address is not closed by a mail server that is down: seven failures, then five emails, then the limit", async () => {
        requestEmailSignIn.mockResolvedValue(NEVER_SENT);
        for (let i = 0; i < 7; i++) expect((await ask("user@example.com", `203.0.113.${10 + i}`)).status).toBe(502);

        requestEmailSignIn.mockResolvedValue({ ok: true });
        const statuses: number[] = [];
        for (let i = 0; i < 6; i++) statuses.push((await ask("user@example.com", `203.0.113.${30 + i}`)).status);

        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it("the network address keeps every attempt: ten failures close it for the hour, for this address and for any other", async () => {
        requestEmailSignIn.mockResolvedValue(NEVER_SENT);

        const statuses: number[] = [];
        for (let i = 0; i < 11; i++) statuses.push((await ask("user@example.com")).status);
        const forAnother = await ask("somebody.else@example.com");

        expect(statuses).toEqual([...Array(10).fill(502), 429]);
        expect(forAnother.status).toBe(429);
        expect(requestEmailSignIn).toHaveBeenCalledTimes(10);
    });

    it("the hour of the address still begins with its first request, given back or not: its end does not move", async () => {
        requestEmailSignIn.mockResolvedValue(NEVER_SENT);
        expect((await ask("user@example.com", OTHER)).status).toBe(502);         // 0:00 - counted and given back

        requestEmailSignIn.mockResolvedValue({ ok: true });
        at(20 * MIN);
        for (let i = 0; i < 5; i++) expect((await ask("user@example.com", `203.0.113.${10 + i}`)).status).toBe(200);
        const sixth = await ask("user@example.com", "203.0.113.99");

        expect(sixth.status).toBe(429);
        expect(sixth.retryAfter).toBe(40 * 60);                                  // until 1:00, not 1:20
    });

    it("a give-back in one hour does nothing to the next", async () => {
        requestEmailSignIn.mockResolvedValue({ ok: true });
        for (let i = 0; i < 5; i++) await ask("user@example.com", `203.0.113.${10 + i}`);

        at(HOUR);
        requestEmailSignIn.mockResolvedValue(NEVER_SENT);
        expect((await ask("user@example.com", "203.0.113.40")).status).toBe(502); // the new hour: counted, given back
        requestEmailSignIn.mockResolvedValue({ ok: true });
        const statuses: number[] = [];
        for (let i = 0; i < 6; i++) statuses.push((await ask("user@example.com", `203.0.113.${50 + i}`)).status);

        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it("every spelling of one mailbox gets the same request back", async () => {
        requestEmailSignIn.mockResolvedValue(NEVER_SENT);
        for (let i = 0; i < 7; i++) expect((await ask(`victim+${i}@proton.me`, `203.0.113.${10 + i}`)).status).toBe(502);

        requestEmailSignIn.mockResolvedValue({ ok: true });
        const statuses: number[] = [];
        for (let i = 0; i < 6; i++) statuses.push((await ask(`victim+x${i}@proton.me`, `203.0.113.${30 + i}`)).status);

        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });
});
