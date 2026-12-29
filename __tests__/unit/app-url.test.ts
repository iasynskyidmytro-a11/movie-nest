import { describe, it, expect } from "vitest";
import { appOrigin } from "@/lib/app-url";
import { SettingError } from "@/lib/setting-error";

// The app's own address, as it is read from `NEXT_PUBLIC_APP_URL`. The origin
// check compares with it, so a wrong setting must stop the server and must
// neither open the check nor close it for everybody.

const inProduction = (address?: string) => appOrigin({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: address });
const inDevelopment = (address?: string) => appOrigin({ NODE_ENV: "development", NEXT_PUBLIC_APP_URL: address });

describe("appOrigin - the address as a browser spells it", () => {
    it.each([
        ["https://app.example.com",       "https://app.example.com"],
        ["https://app.example.com/",      "https://app.example.com"],
        ["HTTPS://App.Example.com:443",   "https://app.example.com"],
        ["https://app.example.com:8443",  "https://app.example.com:8443"],
        ["https://bücher.example",        "https://xn--bcher-kva.example"],
    ])("%s -> %s", (configured, origin) => {
        expect(inProduction(configured)).toBe(origin);
    });
});

describe("appOrigin - an address that is not a bare one is refused, in development too", () => {
    it.each([
        ["only a slash",        "/"],
        ["no scheme",           "app.example.com"],
        ["another scheme",      "ftp://app.example.com"],
        ["a path",              "https://app.example.com/nest"],
        ["a path that the URL parser takes away", "https://app.example.com/path/.."],
        ["a doubled slash",     "https://app.example.com//"],
        ["a query",             "https://app.example.com/?a=1"],
        ["a user name",         "https://someone:not-a-real-password@app.example.com"],
    ])("%s", (_what, configured) => {
        // The whole message: it names the variable and does not repeat its value.
        const message = "[env] NEXT_PUBLIC_APP_URL must be a scheme and a host, with nothing after them: https://app.example.com";

        expect(() => inProduction(configured)).toThrow(new SettingError(message));
        expect(() => inDevelopment(configured)).toThrow(new SettingError(message));
    });
});

describe("appOrigin - what only production asks for", () => {
    it.each([undefined, "", "  "])("no address (%j): refused in production, the local one elsewhere", (configured) => {
        expect(() => inProduction(configured)).toThrow("[env] NEXT_PUBLIC_APP_URL must be set in production");
        expect(inDevelopment(configured)).toBe("http://localhost:3000");
    });

    it("plain http to another computer: refused in production, accepted elsewhere", () => {
        expect(() => inProduction("http://192.0.2.10:3000")).toThrow("[env] NEXT_PUBLIC_APP_URL must start with https://");
        expect(() => inProduction("http://localhost.example.com")).toThrow("[env] NEXT_PUBLIC_APP_URL must start with https://");
        expect(inDevelopment("http://192.0.2.10:3000")).toBe("http://192.0.2.10:3000");
    });

    it.each(["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"])("%s: accepted in production as well", (configured) => {
        expect(inProduction(configured)).toBe(configured);
    });
});
