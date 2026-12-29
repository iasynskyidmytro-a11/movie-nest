import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("next-auth/jwt", () => ({ getToken: vi.fn() }));

import { getToken } from "next-auth/jwt";
import { proxy } from "@/proxy";

const visit = (path: string, cookie = "") =>
    proxy(new NextRequest("http://localhost:3000" + path, { headers: cookie ? { cookie } : {} }));
// A response that lets the request through carries this header.
const letThrough = (res: Response) => res.headers.get("x-middleware-next") === "1";
const target = (res: Response) => { const to = res.headers.get("location"); return to ? new URL(to).pathname + new URL(to).search : null; };

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getToken).mockResolvedValue(null);
});

describe("proxy - /session-expired always reaches its own handler", () => {
    // The reading of the cookie is replaced here (`getToken`) and says "no token" in the
    // first three tests: they differ in the request only. How the real library reads
    // each of these cookies: `__tests__/unit/session-state.test.ts`.
    it("a session cookie that does not decode (the proxy sees no token): let through - the handler is what removes that cookie", async () => {
        const res = await visit("/session-expired", "next-auth.session-token=not-a-token");

        expect(letThrough(res)).toBe(true);
        expect(target(res)).toBeNull();
    });

    it("a cookie under the other name, which the proxy does not read: let through as well", async () => {
        expect(letThrough(await visit("/session-expired", "__Secure-next-auth.session-token=whatever"))).toBe(true);
    });

    it("no cookie at all: let through (the handler sends such a visitor to /login)", async () => {
        expect(letThrough(await visit("/session-expired"))).toBe(true);
    });

    it("a token that decodes: let through, NOT bounced into the app - the handler decides what that session is worth", async () => {
        vi.mocked(getToken).mockResolvedValue({ id: "user_1", sid: "sess_1" } as never);

        const res = await visit("/session-expired", "next-auth.session-token=some-token");

        expect(letThrough(res)).toBe(true);
        expect(target(res)).toBeNull();
    });
});

describe("proxy - the rest of the page protection is as it was", () => {
    it.each(["/nest", "/settings", "/wishlist", "/people", "/session-expired-other"])("%s without a token: sent to /login with the address to come back to", async (path) => {
        expect(target(await visit(path))).toBe(`/login?callbackUrl=${encodeURIComponent(path)}`);
    });

    it.each(["/", "/login", "/login/link"])("%s with a token: sent into the app", async (path) => {
        vi.mocked(getToken).mockResolvedValue({ id: "user_1" } as never);

        expect(target(await visit(path))).toBe("/auth/redirect");
    });

    it.each(["/", "/login", "/terms", "/privacy"])("%s without a token: shown", async (path) => {
        expect(letThrough(await visit(path))).toBe(true);
    });

    it("a protected page with a token: let through (the page itself asks the session registry)", async () => {
        vi.mocked(getToken).mockResolvedValue({ id: "user_1" } as never);

        expect(letThrough(await visit("/nest"))).toBe(true);
    });

    it("an API route without a token: 401; NextAuth's own routes, the sign-in request and the health check are open", async () => {
        expect((await visit("/api/movies")).status).toBe(401);
        expect(letThrough(await visit("/api/auth/session"))).toBe(true);
        expect(letThrough(await visit("/api/email-signin/request"))).toBe(true);
        expect(letThrough(await visit("/api/health"))).toBe(true);
    });
});
