import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session-state", () => ({ readSessionState: vi.fn() }));

import { GET } from "@/app/session-expired/route";
import { readSessionState } from "@/lib/auth/session-state";

const request = (cookie = "next-auth.session-token=abc") =>
    new NextRequest("http://localhost:3000/session-expired", { headers: { cookie } });

const setCookies = (res: Response) => res.headers.getSetCookie();

beforeEach(() => {
    vi.clearAllMocks();
});

describe("GET /session-expired - the session has ended", () => {
    it.each(["invalid", "none"] as const)("%s: the visitor goes to /login", async (status) => {
        vi.mocked(readSessionState).mockResolvedValue({ status });

        const res = await GET(request());

        expect(res.status).toBe(307);
        expect(res.headers.get("location")).toBe("/login");
    });

    it("the session cookie is deleted", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });

        const res = await GET(request());

        const [cookie] = setCookies(res);
        expect(setCookies(res)).toHaveLength(1);
        expect(cookie).toMatch(/^next-auth\.session-token=;/);
        expect(cookie).toMatch(/Max-Age=0/i);
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/Path=\//i);
    });

    it("every form of it is deleted - the https one, the chunked ones - and nothing else", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });

        const res = await GET(request(
            "__Secure-next-auth.session-token=a; next-auth.session-token.0=b; next-auth.session-token.1=c; " +
            "next-auth.csrf-token=keep; next-auth.callback-url=keep; theme=dark",
        ));

        const names = setCookies(res).map((c) => c.split("=")[0]).sort();
        expect(names).toEqual(["__Secure-next-auth.session-token", "next-auth.session-token.0", "next-auth.session-token.1"]);
        // A __Secure- cookie can only be removed by an instruction marked Secure.
        expect(setCookies(res).find((c) => c.startsWith("__Secure-"))).toMatch(/;\s*Secure/i);
    });
});

describe("GET /session-expired - the session could not be checked", () => {
    beforeEach(() => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });
    });

    it("answers 503 and says when to come back", async () => {
        const res = await GET(request());

        expect(res.status).toBe(503);
        expect(res.headers.get("retry-after")).toBe("30");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("location")).toBeNull();
    });

    it("does NOT delete the cookie - the session works again once the database is back", async () => {
        const res = await GET(request());

        expect(setCookies(res)).toEqual([]);
    });

    it("says the session could not be checked - and does NOT claim the visitor is still signed in", async () => {
        const res = await GET(request());
        const html = await res.text();

        expect(res.headers.get("content-type")).toMatch(/text\/html/);
        expect(html).toContain("temporarily unavailable");
        expect(html).toContain("We could not check your session just now. Please try again in a minute.");
        // Whether the session is still good is exactly what is not known
        // here: it may have been ended before the outage, or be ended late.
        expect(html).not.toMatch(/still signed in|signed out|session has ended/i);
        // App text uses a plain hyphen, never a long dash.
        expect(html).not.toMatch(/[–—]/);
    });
});

describe("GET /session-expired - the session is valid after all", () => {
    it("goes back to the app and leaves the cookie alone: the URL cannot sign anybody out", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "valid", userId: "u1", sessionId: "sess_1" });

        const res = await GET(request());

        expect(res.status).toBe(307);
        expect(res.headers.get("location")).toBe("/auth/redirect");
        expect(setCookies(res)).toEqual([]);
    });
});

// ── Where the redirects point ───────────────────────────────
//
// The address a request knows about itself is the address the SERVER
// listens on. Behind a reverse proxy that is an internal one: on the stand
// of 2026-12-05 the app ran on port 3101 behind a proxy on 3100, and a
// browser whose session had ended was sent to http://localhost:3101/login.
// The answer is a relative `Location` now: no address is built at all.

describe("GET /session-expired - where the redirects point", () => {
    /** What Next.js hands the route behind a proxy: its own host and port, whatever the visitor typed. */
    const INTERNAL = "http://localhost:3101/session-expired";
    const PUBLIC   = "https://movienest.example/session-expired";

    const from = (url: string, headers: Record<string, string> = {}) =>
        new NextRequest(url, { headers: { cookie: "next-auth.session-token=abc", ...headers } });
    /** Everything of an answer that reaches the browser. */
    const wire = async (res: Response) =>
        [...res.headers.entries()].map(([name, value]) => `${name}: ${value}`).join("\n") + "\n\n" + await res.text();

    const OUTCOMES = [
        ["an ended session",  { status: "invalid" }                                  as const, "/login"],
        ["no session at all", { status: "none" }                                     as const, "/login"],
        ["a valid session",   { status: "valid", userId: "u1", sessionId: "sess_1" } as const, "/auth/redirect"],
    ] as const;

    it.each(OUTCOMES)("%s behind a reverse proxy: a path of the site - the server's own address is not in the answer", async (_what, state, path) => {
        vi.mocked(readSessionState).mockResolvedValue(state);

        const res = await GET(from(INTERNAL));

        expect(res.status).toBe(307);
        expect(res.headers.get("location")).toBe(path);
        // The browser resolves it against the address IT used - the public one.
        expect(new URL(res.headers.get("location")!, PUBLIC).toString()).toBe(`https://movienest.example${path}`);
        const sent = await wire(res);
        for (const internal of ["localhost", "3101", "http:", "https:", "//"]) expect(sent).not.toContain(internal);
    });

    it.each(OUTCOMES)("%s: what the request says about its own address changes nothing", async (_what, state, path) => {
        vi.mocked(readSessionState).mockResolvedValue(state);

        const res = await GET(from(INTERNAL, {
            "host":               "evil.example",
            "x-forwarded-host":   "evil.example",
            "x-forwarded-proto":  "https",
            "x-forwarded-port":   "8443",
            "x-forwarded-for":    "203.0.113.7",
            "forwarded":          "for=203.0.113.7;host=evil.example;proto=https",
            "x-original-url":     "https://evil.example/",
            "x-rewrite-url":      "https://evil.example/",
            "origin":             "https://evil.example",
            "referer":            "https://evil.example/somewhere",
        }));

        expect(res.headers.get("location")).toBe(path);
        expect(await wire(res)).not.toContain("evil.example");
    });

    it.each([
        "?callbackUrl=https://evil.example/",
        "?callbackUrl=//evil.example",
        "?next=https://evil.example&redirect=https://evil.example&url=https://evil.example&returnTo=https://evil.example",
        "?to=%2F%2Fevil.example",
        "?location=/\\evil.example",
        "?callbackUrl=javascript:alert(1)",
        "#https://evil.example",
    ])("nothing in the address of the request can choose the destination (%s)", async (extra) => {
        for (const [, state, path] of OUTCOMES) {
            vi.mocked(readSessionState).mockResolvedValue(state);

            const res = await GET(from(INTERNAL + extra));

            expect(res.headers.get("location")).toBe(path);
            expect(await wire(res)).not.toMatch(/evil|javascript/);
        }
    });

    it("the destination is one of two fixed pages of this site: one leading slash, no scheme, no host", async () => {
        const seen = new Set<string>();
        for (const [, state] of OUTCOMES) {
            vi.mocked(readSessionState).mockResolvedValue(state);
            seen.add((await GET(from(INTERNAL))).headers.get("location")!);
        }

        expect([...seen].sort()).toEqual(["/auth/redirect", "/login"]);
        for (const location of seen) expect(location).toMatch(/^\/[a-z]+(\/[a-z]+)?$/);
    });

    it("an ended session behind a proxy still loses its cookie in that same answer", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });

        const res = await GET(from(INTERNAL, { "host": "evil.example", "x-forwarded-proto": "https" }));

        expect(res.headers.get("location")).toBe("/login");
        expect(setCookies(res)).toHaveLength(1);
        expect(setCookies(res)[0]).toMatch(/^next-auth\.session-token=;.*Max-Age=0/i);
        expect(setCookies(res)[0]).not.toMatch(/Domain=/i);
    });

    it("the route never builds an address from the request", () => {
        // Without comments: they explain exactly what is not done.
        const code = fs.readFileSync(path.join(process.cwd(), "app/session-expired/route.ts"), "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

        expect(code).not.toMatch(/nextUrl|request\.url|\.origin|new URL\(|NextResponse\.redirect|headers\.get|appBaseUrl|process\.env/);
        expect(code.match(/redirectWithinSite\("\/[a-z/]+"\)/g)).toEqual(['redirectWithinSite("/auth/redirect")', 'redirectWithinSite("/login")']);
    });
});

describe("GET /session-expired", () => {
    it("decides from the request's own cookie", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });
        const req = request();

        await GET(req);

        expect(readSessionState).toHaveBeenCalledWith(req);
    });
});
