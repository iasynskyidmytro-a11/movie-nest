import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { forbiddenResponse, isSameOrigin } from "@/lib/request-security";

// The check every state-changing route makes before it acts: is the request's
// `Origin` the address this app is configured with (`NEXT_PUBLIC_APP_URL`)?
// The route tests replace this module, and the test that walks all routes
// checks that they call it. Here the real function runs. How the address is
// read and which ones are refused: app-url.test.ts.

const APP = "https://app.example.com";

function requestFrom(origin: string, more: Record<string, string> = {}): Request {
    return new Request(`${APP}/api/movies`, { method: "POST", headers: { origin, ...more } });
}

// The address is read when the function is called, so it can be set per test.
beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_APP_URL", APP); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("isSameOrigin - the app's own address", () => {
    it("accepts a request whose Origin is the configured address", () => {
        expect(isSameOrigin(requestFrom(APP))).toBe(true);
    });

    it("accepts it when the address is configured in another spelling than a browser's", () => {
        vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://App.Example.com:443/");

        expect(isSameOrigin(requestFrom(APP))).toBe(true);
    });

    it("without a configured address, outside production: the local address and no other", () => {
        vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined);

        expect(isSameOrigin(requestFrom("http://localhost:3000"))).toBe(true);
        expect(isSameOrigin(requestFrom("https://evil.test"))).toBe(false);
    });

    it("without a configured address, in production: nobody is let through", () => {
        vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined);
        vi.stubEnv("NODE_ENV", "production");

        expect(() => isSameOrigin(requestFrom("http://localhost:3000"))).toThrow("[env] NEXT_PUBLIC_APP_URL");
    });
});

describe("isSameOrigin - no Origin", () => {
    it.each<[string, Record<string, string>]>([
        ["nothing else to go by",       {}],
        ["a Referer of the app's own",  { referer: `${APP}/nest` }],
        ["an empty Origin",             { origin: "" }],
    ])("refuses the request: %s", (_what, headers) => {
        expect(isSameOrigin(new Request(`${APP}/api/movies`, { method: "POST", headers }))).toBe(false);
    });
});

describe("isSameOrigin - another address", () => {
    it.each([
        ["another site",                           "https://evil.test"],
        ["the same host over another scheme",      "http://app.example.com"],
        ["the same host on another port",          "https://app.example.com:8443"],
        ["a sub-domain of the app",                "https://www.app.example.com"],
        ["the domain above the app",               "https://example.com"],
        ["a host that begins with the app's host", "https://app.example.com.evil.test"],
        ["a host that ends with the app's host",   "https://evil-app.example.com"],
        ["the app's host as a user name",          "https://app.example.com@evil.test"],
        ["the opaque origin",                      "null"],
        ["a value that is not an address",         "not an origin"],
    ])("refuses %s (%s)", (_what, origin) => {
        expect(isSameOrigin(requestFrom(origin))).toBe(false);
    });

    // A browser writes Origin in lower case, without the scheme's default
    // port and without a path. The comparison is exact: only that spelling is
    // the app's own address.
    it.each([
        ["in upper case",          "HTTPS://APP.EXAMPLE.COM"],
        ["with the default port",  "https://app.example.com:443"],
        ["with a slash at the end", "https://app.example.com/"],
        ["with a path",            "https://app.example.com/nest"],
    ])("refuses the app's address written %s (%s)", (_how, origin) => {
        expect(isSameOrigin(requestFrom(origin))).toBe(false);
    });

    it("decides by Origin alone - Referer changes nothing either way", () => {
        expect(isSameOrigin(requestFrom("https://evil.test", { referer: `${APP}/nest` }))).toBe(false);
        expect(isSameOrigin(requestFrom(APP, { referer: "https://evil.test/page" }))).toBe(true);
    });
});

describe("forbiddenResponse", () => {
    it("answers 403 with a JSON error", async () => {
        const response = forbiddenResponse();

        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: "Forbidden" });
    });
});
