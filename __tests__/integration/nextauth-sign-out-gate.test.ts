import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";

// NextAuth itself is replaced by a recorder: what is tested here is which
// requests reach it, and which are answered before it.
const { nextAuthHandler } = vi.hoisted(() => ({ nextAuthHandler: vi.fn() }));
vi.mock("next-auth", () => ({ default: vi.fn(() => nextAuthHandler) }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/auth/session-state", () => ({ readSessionState: vi.fn() }));

import * as route from "@/app/api/auth/[...nextauth]/route";
import { gateSignOut } from "@/lib/auth/sign-out-gate";
import { readSessionState } from "@/lib/auth/session-state";

const ORIGIN = "http://localhost:3000";
const context = (...nextauth: string[]) => ({ params: Promise.resolve({ nextauth }) });
const post = (action: string) =>
    new NextRequest(`${ORIGIN}/api/auth/${action}`, {
        method:  "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: "next-auth.session-token=abc" },
        body:    "csrfToken=whatever&json=true",
    });
const VALID = { status: "valid", userId: "u1", sessionId: "sess_1" } as const;

beforeEach(() => {
    vi.clearAllMocks();
    nextAuthHandler.mockResolvedValue(new Response('{"url":"http://localhost:3000/"}', { status: 200 }));
    vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });
});

describe("gateSignOut - reads, decides, changes nothing", () => {
    it("the registry cannot be asked: 503, with a hint when to retry", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });

        const refusal = await gateSignOut(post("signout"));

        expect(refusal?.status).toBe(503);
        expect(refusal?.headers.get("retry-after")).toBe("30");
        expect(await refusal?.json()).toEqual({ error: "Service temporarily unavailable" });
    });

    it("the session is still valid: refused - a valid session is not ended through this action", async () => {
        vi.mocked(readSessionState).mockResolvedValue(VALID);

        const refusal = await gateSignOut(post("signout"));

        expect(refusal?.status).toBe(409);
        expect(JSON.stringify(await refusal?.json())).not.toContain("sess_1");
    });

    it.each(["invalid", "none"] as const)("the session is %s: no refusal - NextAuth may clear the leftover cookie", async (status) => {
        vi.mocked(readSessionState).mockResolvedValue({ status });

        expect(await gateSignOut(post("signout"))).toBeNull();
    });

    it.each([
        ["unavailable", { status: "unavailable" } as const],
        ["valid",       VALID],
    ])("a refusal (%s) never carries a Set-Cookie: the session cookie stays", async (_name, state) => {
        vi.mocked(readSessionState).mockResolvedValue(state);

        const refusal = await gateSignOut(post("signout"));

        expect(refusal?.headers.getSetCookie()).toEqual([]);
    });

    it("it has no way to change the database: it imports the read-only helper and nothing that writes", () => {
        const source = fs.readFileSync(path.join(process.cwd(), "lib", "auth", "sign-out-gate.ts"), "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "");

        const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]).sort();
        expect(imports).toEqual(["@/lib/auth/session-state", "next/server"]);
        expect(source).not.toMatch(/revoke|prisma|delete|update|create/i);
    });
});

describe("POST /api/auth/signout - through the route", () => {
    it("registry unreachable: 503, and NextAuth's sign-out is NOT called", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });

        const res = await route.POST(post("signout"), context("signout"));

        expect(res.status).toBe(503);
        expect(nextAuthHandler).not.toHaveBeenCalled();
    });

    it("session still valid: 409, and NextAuth's sign-out is NOT called - whatever CSRF token the request carries", async () => {
        vi.mocked(readSessionState).mockResolvedValue(VALID);

        const res = await route.POST(post("signout"), context("signout"));

        expect(res.status).toBe(409);
        expect(nextAuthHandler).not.toHaveBeenCalled();
    });

    it("session already ended: handed to NextAuth untouched - same request (body unread), same context", async () => {
        const request = post("signout");
        const ctx = context("signout");

        const res = await route.POST(request, ctx);

        expect(nextAuthHandler).toHaveBeenCalledTimes(1);
        expect(nextAuthHandler).toHaveBeenCalledWith(request, ctx);
        expect(request.bodyUsed).toBe(false);
        expect(res.status).toBe(200);
    });

    it("no session cookie: handed to NextAuth as well", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "none" });

        await route.POST(post("signout"), context("signout"));

        expect(nextAuthHandler).toHaveBeenCalledTimes(1);
    });
});

describe("every other NextAuth action is left alone", () => {
    it.each([
        ["the emailed code / link",      ["callback", "email-code"]],
        ["the Google callback",          ["callback", "google"]],
        ["starting a Google sign-in",    ["signin", "google"]],
        ["the session update",           ["session"]],
        ["the client log endpoint",      ["_log"]],
    ])("POST %s: straight to NextAuth, the gate is not even consulted", async (_name, segments) => {
        const request = post(segments.join("/"));
        const ctx = context(...segments);

        await route.POST(request, ctx);

        expect(readSessionState).not.toHaveBeenCalled();
        expect(nextAuthHandler).toHaveBeenCalledWith(request, ctx);
    });

    it("a POST whose path only LOOKS like sign-out is not gated, and one that IS sign-out cannot dodge the gate", async () => {
        await route.POST(post("callback/signout"), context("callback", "signout"));
        expect(readSessionState).not.toHaveBeenCalled();

        vi.mocked(readSessionState).mockResolvedValue(VALID);
        const res = await route.POST(post("signout/anything"), context("signout", "anything"));
        expect(res.status).toBe(409);
    });

    it("GET is NextAuth's own handler - session, csrf, providers and the OAuth return go through unchanged", () => {
        expect(route.GET).toBe(nextAuthHandler);
    });

    it("the route exports GET and POST only", () => {
        expect(Object.keys(route).sort()).toEqual(["GET", "POST"]);
    });
});
