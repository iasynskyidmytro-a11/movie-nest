import { describe, it, expect, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { cookies } from "next/headers";
import { clearSessionCookies, isSessionCookie, requestCarriesSessionCookie } from "@/lib/auth/session-cookie";

const request = (cookie: string) => new NextRequest("http://localhost:3000/x", { headers: { cookie } });
const cleared = (cookie: string) => {
    const response = NextResponse.json({ ok: true });
    clearSessionCookies(request(cookie), response);
    return response.headers.getSetCookie();
};

describe("isSessionCookie", () => {
    it.each([
        "next-auth.session-token",
        "__Secure-next-auth.session-token",
        "next-auth.session-token.0",
        "next-auth.session-token.7",
        "__Secure-next-auth.session-token.0",
        "__Secure-next-auth.session-token.12",
    ])("%s is one", (name) => {
        expect(isSessionCookie(name)).toBe(true);
    });

    // NextAuth collects its session token from EVERY cookie whose name
    // starts with the session cookie's name. A token in a cookie renamed
    // like these is a session for NextAuth - so it must be one here.
    it.each([
        "next-auth.session-token.x",
        "next-auth.session-tokens",
        "next-auth.session-token-old",
        "next-auth.session-token.0.bak",
        "__Secure-next-auth.session-token.backup",
        "__Secure-next-auth.session-token_copy",
    ])("%s is one too - NextAuth reads it as (part of) the session token", (name) => {
        expect(isSessionCookie(name)).toBe(true);
    });

    it.each([
        "next-auth.csrf-token",
        "__Host-next-auth.csrf-token",
        "next-auth.callback-url",
        "__Secure-next-auth.callback-url",
        "next-auth.state",
        "next-auth.pkce.code_verifier",
        "__Secure-next-auth.pkce.code_verifier",
        "next-auth.nonce",
        "my-next-auth.session-token",
        "__Host-next-auth.session-token",
        "next-auth.session-toke",
        "session-token",
        "NEXT-AUTH.SESSION-TOKEN",
        "theme",
    ])("%s is not", (name) => {
        expect(isSessionCookie(name)).toBe(false);
    });

    it("is the same rule NextAuth uses to collect the token: by the start of the name", async () => {
        const { readFileSync } = await import("fs");
        const { join } = await import("path");
        const store = readFileSync(join(process.cwd(), "node_modules/next-auth/core/lib/cookie.js"), "utf8");

        // If an upgrade changes this, isSessionCookie has to follow it.
        expect(store.match(/if \(name\.startsWith\(cookieName\)\)/g)?.length).toBe(3);
        expect(store).toContain('name: `${cookiePrefix}next-auth.session-token`');
        expect(store).toContain('const cookiePrefix = useSecureCookies ? "__Secure-" : "";');
    });
});

describe("clearSessionCookies", () => {
    it("plain cookie (http): removed with the attributes a browser needs to accept the removal", () => {
        const [instruction, ...rest] = cleared("next-auth.session-token=abc");

        expect(rest).toEqual([]);
        expect(instruction).toMatch(/^next-auth\.session-token=;/);
        expect(instruction).toMatch(/Max-Age=0/i);
        expect(instruction).toMatch(/Path=\//i);
        expect(instruction).toMatch(/HttpOnly/i);
        expect(instruction).toMatch(/SameSite=lax/i);
        expect(instruction).not.toMatch(/;\s*Secure/i);
    });

    it("https cookie (__Secure-): the removal is marked Secure - a browser ignores it otherwise", () => {
        const [instruction] = cleared("__Secure-next-auth.session-token=abc");

        expect(instruction).toMatch(/^__Secure-next-auth\.session-token=;/);
        expect(instruction).toMatch(/Max-Age=0/i);
        expect(instruction).toMatch(/;\s*Secure/i);
    });

    it("a token split into chunks: every chunk is removed", () => {
        const names = cleared("next-auth.session-token.0=a; next-auth.session-token.1=b; next-auth.session-token.2=c")
            .map((c) => c.split("=")[0]);

        expect(names.sort()).toEqual(["next-auth.session-token.0", "next-auth.session-token.1", "next-auth.session-token.2"]);
    });

    it("https and chunked together", () => {
        const instructions = cleared("__Secure-next-auth.session-token.0=a; __Secure-next-auth.session-token.1=b");

        expect(instructions).toHaveLength(2);
        for (const instruction of instructions) {
            expect(instruction).toMatch(/Max-Age=0/i);
            expect(instruction).toMatch(/;\s*Secure/i);
        }
    });

    it("a cookie that only starts with the session cookie's name is removed as well - NextAuth would go on reading it", () => {
        const names = cleared("next-auth.session-token.x=a; next-auth.session-token-old=b; __Secure-next-auth.session-token.backup=c; theme=dark")
            .map((c) => c.split("=")[0]);

        expect(names.sort()).toEqual(["__Secure-next-auth.session-token.backup", "next-auth.session-token-old", "next-auth.session-token.x"]);
    });

    it("nothing else is touched: the CSRF and callback cookies and the app's own stay", () => {
        const names = cleared(
            "next-auth.csrf-token=t%7Ch; next-auth.callback-url=u; __Host-next-auth.csrf-token=x; theme=dark; next-auth.session-token=abc",
        ).map((c) => c.split("=")[0]);

        expect(names).toEqual(["next-auth.session-token"]);
    });

    it("a request without a session cookie: no instruction at all", () => {
        expect(cleared("theme=dark")).toEqual([]);
    });
});

describe("requestCarriesSessionCookie", () => {
    const sent = (jar: Record<string, string>) =>
        vi.mocked(cookies).mockResolvedValue({ getAll: () => Object.entries(jar).map(([name, value]) => ({ name, value })) } as never);

    it.each([
        ["plain",                 { "next-auth.session-token": "x" }],
        ["__Secure-",             { "__Secure-next-auth.session-token": "x" }],
        ["chunks",                { "next-auth.session-token.0": "x", "next-auth.session-token.1": "y" }],
        ["__Secure- chunks",      { "__Secure-next-auth.session-token.0": "x", "__Secure-next-auth.session-token.1": "y" }],
        ["one chunk left behind", { "next-auth.session-token.3": "x" }],
        ["among other cookies",   { theme: "dark", "next-auth.csrf-token": "c", "__Secure-next-auth.session-token": "x" }],
        ["renamed: a suffix that is not a number",  { "next-auth.session-token.x": "x" }],
        ["renamed: something appended",              { "next-auth.session-token-old": "x" }],
        ["renamed, https start",                     { "__Secure-next-auth.session-token.backup": "x" }],
    ])("%s: yes", async (_name, jar) => {
        sent(jar);
        expect(await requestCarriesSessionCookie()).toBe(true);
    });

    it.each([
        ["no cookies at all",             {}],
        ["only NextAuth's other cookies", { "next-auth.csrf-token": "c", "next-auth.callback-url": "u", "next-auth.state": "s", "next-auth.pkce.code_verifier": "p" }],
        ["names that only resemble it",   { "session-token": "x", "my-next-auth.session-token": "x", "__Host-next-auth.session-token": "x" }],
        ["an empty value",                { "next-auth.session-token": "" }],
    ])("%s: no", async (_name, jar) => {
        sent(jar);
        expect(await requestCarriesSessionCookie()).toBe(false);
    });

    it("it does not judge the cookie: garbage counts as much as a real token", async () => {
        sent({ "next-auth.session-token": "not-a-token" });
        expect(await requestCarriesSessionCookie()).toBe(true);
    });

    it("outside a request it throws instead of answering 'none'", async () => {
        vi.mocked(cookies).mockRejectedValue(new Error("outside a request scope"));
        await expect(requestCarriesSessionCookie()).rejects.toThrow();
    });
});
