import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

const { db } = vi.hoisted(() => ({
    db: { account: { findUnique: vi.fn(), create: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
    buildGooglePendingToken,
    verifyGooglePendingToken,
    linkPendingGoogleAccount,
    GOOGLE_PENDING_TTL_MS,
} from "@/lib/auth/google-pending";
import { buildDeleteToken } from "@/lib/auth/delete-token";
import { readEmailAddress } from "@/lib/email-address";

const SUB   = "108123456789012345678";
const EMAIL = "me@company.example";
const USER  = { id: "user_1", email: EMAIL };

beforeAll(() => {
    process.env.NEXTAUTH_SECRET = "test-secret-32-chars-long-enough!";
});
afterAll(() => {
    delete process.env.NEXTAUTH_SECRET;
});

beforeEach(() => {
    vi.clearAllMocks();
    db.account.findUnique.mockResolvedValue(null);
    db.account.create.mockResolvedValue({});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("pending Google token", () => {
    it("vouches for the Google sub when presented with the same mailbox", () => {
        const token = buildGooglePendingToken(SUB, EMAIL);

        expect(verifyGooglePendingToken(token, EMAIL)).toBe(SUB);
        expect(verifyGooglePendingToken(token, "  ME@Company.Example ")).toBe(SUB);
    });

    it.each([
        ["an accent as a character of its own", "jose\u0301@company.example"],
        ["an international domain",             "me@xn--e1aybc.example"],
    ])("the address as Google gives it and as the form reads it are one mailbox: %s", (_what, email) => {
        const token = buildGooglePendingToken(SUB, email);

        expect(verifyGooglePendingToken(token, readEmailAddress(email)!)).toBe(SUB);
    });

    it("is worthless for any other mailbox", () => {
        const token = buildGooglePendingToken(SUB, EMAIL);

        expect(verifyGooglePendingToken(token, "someone@else.example")).toBeNull();
    });

    it("cannot be re-pointed at another Google account", () => {
        const [, sig] = buildGooglePendingToken(SUB, EMAIL).split(".");
        const forged = `${Buffer.from(JSON.stringify(["999", Date.now()])).toString("base64url")}.${sig}`;

        expect(verifyGooglePendingToken(forged, EMAIL)).toBeNull();
    });

    it("expires after 15 minutes", () => {
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(0);
        const token = buildGooglePendingToken(SUB, EMAIL);

        now.mockReturnValue(GOOGLE_PENDING_TTL_MS);
        expect(verifyGooglePendingToken(token, EMAIL)).toBe(SUB);

        now.mockReturnValue(GOOGLE_PENDING_TTL_MS + 1);
        expect(verifyGooglePendingToken(token, EMAIL)).toBeNull();
    });

    it("a token of another purpose is not accepted", () => {
        expect(verifyGooglePendingToken(buildDeleteToken(SUB, EMAIL), EMAIL)).toBeNull();
        expect(verifyGooglePendingToken("garbage", EMAIL)).toBeNull();
        expect(verifyGooglePendingToken("", EMAIL)).toBeNull();
    });
});

describe("linkPendingGoogleAccount", () => {
    it("no token: nothing happens", async () => {
        expect(await linkPendingGoogleAccount(USER, undefined)).toBe("ignored");
        expect(await linkPendingGoogleAccount(USER, "")).toBe("ignored");
        expect(db.account.findUnique).not.toHaveBeenCalled();
    });

    it("valid token for this mailbox: links the Google account to the user", async () => {
        const token = buildGooglePendingToken(SUB, EMAIL);

        const outcome = await linkPendingGoogleAccount(USER, token);

        expect(outcome).toBe("linked");
        expect(db.account.create).toHaveBeenCalledWith({
            data: { userId: "user_1", type: "oauth", provider: "google", providerAccountId: SUB },
        });
    });

    it("token issued for ANOTHER mailbox: nothing is linked", async () => {
        // A browser that went through Google as X cannot attach that Google
        // account to whoever just proved mailbox Y.
        const token = buildGooglePendingToken(SUB, "attacker-claimed@other.example");

        const outcome = await linkPendingGoogleAccount(USER, token);

        expect(outcome).toBe("ignored");
        expect(db.account.findUnique).not.toHaveBeenCalled();
        expect(db.account.create).not.toHaveBeenCalled();
    });

    it("forged or expired token: nothing is linked", async () => {
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(0);
        const expired = buildGooglePendingToken(SUB, EMAIL);
        now.mockReturnValue(GOOGLE_PENDING_TTL_MS + 1);

        expect(await linkPendingGoogleAccount(USER, expired)).toBe("ignored");
        expect(await linkPendingGoogleAccount(USER, "not-a-token")).toBe("ignored");
        expect(db.account.create).not.toHaveBeenCalled();
    });

    it("Google account already linked to this user: no duplicate", async () => {
        db.account.findUnique.mockResolvedValue({ userId: "user_1" });

        const outcome = await linkPendingGoogleAccount(USER, buildGooglePendingToken(SUB, EMAIL));

        expect(outcome).toBe("already_linked");
        expect(db.account.create).not.toHaveBeenCalled();
    });

    it("Google account already linked to SOMEONE ELSE: left alone", async () => {
        db.account.findUnique.mockResolvedValue({ userId: "another_user" });

        const outcome = await linkPendingGoogleAccount(USER, buildGooglePendingToken(SUB, EMAIL));

        expect(outcome).toBe("ignored");
        expect(db.account.create).not.toHaveBeenCalled();
    });

    it("database failure: reported as not linked, never thrown into the sign-in", async () => {
        db.account.create.mockRejectedValue(Object.assign(new Error("Can't reach database server at db.internal.example:5432"), { code: "P1001" }));
        const error = vi.spyOn(console, "error").mockImplementation(() => {});

        const outcome = await linkPendingGoogleAccount(USER, buildGooglePendingToken(SUB, EMAIL));

        expect(outcome).toBe("ignored");
        // The kind of the error: its text can name the database's address.
        expect(error.mock.calls).toEqual([["[google-pending] could not link the Google account: Error P1001 - the database server cannot be reached"]]);
        error.mockRestore();
    });
});
