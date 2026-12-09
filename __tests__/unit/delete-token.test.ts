import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { createHmac } from "crypto";
import {
    buildDeleteToken,
    verifyDeleteToken,
    DELETE_TOKEN_TTL_MS,
} from "@/lib/auth/delete-token";
import { buildGooglePendingToken } from "@/lib/auth/google-pending";

const SECRET  = "test-secret-32-chars-long-enough!";
const USER_ID = "user_abc123";
const EMAIL   = "user@example.com";

beforeAll(() => {
    process.env.NEXTAUTH_SECRET = SECRET;
});

afterAll(() => {
    delete process.env.NEXTAUTH_SECRET;
});

afterEach(() => {
    vi.restoreAllMocks();
});

function splitToken(token: string): [string, string] {
    const [body, sig] = token.split(".");
    return [body, sig];
}

describe("buildDeleteToken", () => {
    it("returns a URL-safe token", () => {
        expect(buildDeleteToken(USER_ID, EMAIL)).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    });

    it("does not contain the email address", () => {
        const [body] = splitToken(buildDeleteToken(USER_ID, EMAIL));
        const decoded = Buffer.from(body, "base64url").toString("utf8");

        expect(decoded).not.toContain(EMAIL);
        expect(decoded).not.toContain("example.com");
    });
});

describe("verifyDeleteToken", () => {
    it("accepts a fresh token for the same user and email", () => {
        const token = buildDeleteToken(USER_ID, EMAIL);

        expect(verifyDeleteToken(token, { userId: USER_ID, email: EMAIL })).toEqual({ valid: true });
    });

    it("rejects a token issued for another user as wrong_user", () => {
        const token = buildDeleteToken(USER_ID, EMAIL);

        expect(verifyDeleteToken(token, { userId: "someone_else", email: EMAIL }))
            .toEqual({ valid: false, reason: "wrong_user" });
    });

    it("rejects the token once the account email has changed", () => {
        const token = buildDeleteToken(USER_ID, EMAIL);

        expect(verifyDeleteToken(token, { userId: USER_ID, email: "new@example.com" }))
            .toEqual({ valid: false, reason: "invalid" });
    });

    it("rejects a tampered signature", () => {
        const [body, sig] = splitToken(buildDeleteToken(USER_ID, EMAIL));
        const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);

        expect(verifyDeleteToken(`${body}.${flipped}`, { userId: USER_ID, email: EMAIL }))
            .toEqual({ valid: false, reason: "invalid" });
    });

    it("rejects a token whose issue time was moved forward", () => {
        vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const [, sig] = splitToken(buildDeleteToken(USER_ID, EMAIL));
        const forgedBody = Buffer.from(JSON.stringify([USER_ID, 9_000_000])).toString("base64url");

        expect(verifyDeleteToken(`${forgedBody}.${sig}`, { userId: USER_ID, email: EMAIL }))
            .toEqual({ valid: false, reason: "invalid" });
    });

    it("rejects a token re-pointed at another user id", () => {
        vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const [, sig] = splitToken(buildDeleteToken(USER_ID, EMAIL));
        const forgedBody = Buffer.from(JSON.stringify(["victim", 1_000_000])).toString("base64url");

        expect(verifyDeleteToken(`${forgedBody}.${sig}`, { userId: "victim", email: "victim@example.com" }))
            .toEqual({ valid: false, reason: "invalid" });
    });

    it("is still valid exactly at the TTL boundary", () => {
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(0);
        const token = buildDeleteToken(USER_ID, EMAIL);

        now.mockReturnValue(DELETE_TOKEN_TTL_MS);

        expect(verifyDeleteToken(token, { userId: USER_ID, email: EMAIL })).toEqual({ valid: true });
    });

    it("expires one millisecond after the TTL", () => {
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(0);
        const token = buildDeleteToken(USER_ID, EMAIL);

        now.mockReturnValue(DELETE_TOKEN_TTL_MS + 1);

        expect(verifyDeleteToken(token, { userId: USER_ID, email: EMAIL }))
            .toEqual({ valid: false, reason: "expired" });
    });

    it.each([
        ["empty string",           ""],
        ["no separator",           "abcdef"],
        ["too many parts",         "a.b.c"],
        ["empty signature",        "abc."],
        ["empty body",             ".abc"],
        ["body is not JSON",       `${Buffer.from("not json").toString("base64url")}.abc`],
        ["body is not a pair",     `${Buffer.from(JSON.stringify([USER_ID])).toString("base64url")}.abc`],
        ["issue time is a string", `${Buffer.from(JSON.stringify([USER_ID, "0"])).toString("base64url")}.abc`],
        ["user id is not a string", `${Buffer.from(JSON.stringify([42, 0])).toString("base64url")}.abc`],
    ])("rejects malformed input: %s", (_label, token) => {
        expect(verifyDeleteToken(token, { userId: USER_ID, email: EMAIL }))
            .toEqual({ valid: false, reason: "invalid" });
    });

    // ── Isolation from other uses of NEXTAUTH_SECRET ──────────────────────────

    it("rejects a token of another kind (pending Google sign-in) presented as a deletion token", () => {
        // Same signing mechanism, same subject and email - only the purpose differs.
        const other = buildGooglePendingToken(USER_ID, EMAIL);

        expect(verifyDeleteToken(other, { userId: USER_ID, email: EMAIL }).valid).toBe(false);
    });

    it("rejects a signature made with the raw secret instead of the derived key", () => {
        vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const body = Buffer.from(JSON.stringify([USER_ID, 1_000_000])).toString("base64url");
        const rawKeySig = createHmac("sha256", SECRET)
            .update(JSON.stringify(["account-deletion", USER_ID, EMAIL, 1_000_000]))
            .digest("base64url");

        expect(verifyDeleteToken(`${body}.${rawKeySig}`, { userId: USER_ID, email: EMAIL }))
            .toEqual({ valid: false, reason: "invalid" });
    });

    it("rejects a token signed under a different secret", () => {
        const token = buildDeleteToken(USER_ID, EMAIL);

        process.env.NEXTAUTH_SECRET = "another-secret-32-chars-long-yes!";
        try {
            expect(verifyDeleteToken(token, { userId: USER_ID, email: EMAIL }))
                .toEqual({ valid: false, reason: "invalid" });
        } finally {
            process.env.NEXTAUTH_SECRET = SECRET;
        }
    });
});
