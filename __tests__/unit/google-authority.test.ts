import { describe, it, expect } from "vitest";
import { isGoogleAuthoritativeForEmail } from "@/lib/auth/google-authority";
import { safeCallbackUrl } from "@/lib/safe-callback-url";

describe("isGoogleAuthoritativeForEmail", () => {
    it("Gmail address with a verified email: authoritative", () => {
        expect(isGoogleAuthoritativeForEmail({ email: "someone@gmail.com", email_verified: true })).toBe(true);
        expect(isGoogleAuthoritativeForEmail({ email: "Someone@GoogleMail.com", email_verified: true })).toBe(true);
    });

    it("Workspace account whose hosted domain matches the address: authoritative", () => {
        expect(isGoogleAuthoritativeForEmail({ email: "me@company.example", email_verified: true, hd: "company.example" })).toBe(true);
        expect(isGoogleAuthoritativeForEmail({ email: "me@Company.Example", email_verified: true, hd: "company.example" })).toBe(true);
    });

    it("Google account on an address Google does not host: NOT authoritative", () => {
        // email_verified only says the address was confirmed at some point.
        expect(isGoogleAuthoritativeForEmail({ email: "me@yahoo.example", email_verified: true })).toBe(false);
    });

    it("hosted domain that does not match the address: NOT authoritative", () => {
        expect(isGoogleAuthoritativeForEmail({ email: "me@other.example", email_verified: true, hd: "company.example" })).toBe(false);
        expect(isGoogleAuthoritativeForEmail({ email: "me@company.example", email_verified: true, hd: "" })).toBe(false);
    });

    it("unverified email: never authoritative, even for Gmail", () => {
        expect(isGoogleAuthoritativeForEmail({ email: "someone@gmail.com", email_verified: false })).toBe(false);
        expect(isGoogleAuthoritativeForEmail({ email: "someone@gmail.com" })).toBe(false);
    });

    it("a look-alike domain is not Gmail", () => {
        expect(isGoogleAuthoritativeForEmail({ email: "someone@gmail.com.evil.example", email_verified: true })).toBe(false);
        expect(isGoogleAuthoritativeForEmail({ email: "someone@notgmail.com", email_verified: true })).toBe(false);
    });

    it("garbage input: not authoritative", () => {
        expect(isGoogleAuthoritativeForEmail(undefined)).toBe(false);
        expect(isGoogleAuthoritativeForEmail(null)).toBe(false);
        expect(isGoogleAuthoritativeForEmail({ email: 42, email_verified: true })).toBe(false);
        expect(isGoogleAuthoritativeForEmail({ email: "no-at-sign", email_verified: true })).toBe(false);
    });
});

describe("safeCallbackUrl", () => {
    it("keeps a path on this site, query included", () => {
        expect(safeCallbackUrl("/nest")).toBe("/nest");
        expect(safeCallbackUrl("/settings/delete-account?token=a.b-c_d")).toBe("/settings/delete-account?token=a.b-c_d");
    });

    it.each([
        ["absolute URL",            "https://evil.example/"],
        ["protocol-relative",       "//evil.example"],
        ["backslash variant",       "/\\evil.example"],
        ["backslash further in",    "/ok\\evil"],
        ["scheme",                  "javascript:alert(1)"],
        ["relative without slash",  "nest"],
        ["empty",                   ""],
        ["newline",                 "/nest\nSet-Cookie: x=1"],
        ["not a string",            42],
        ["null",                    null],
        ["too long",                "/" + "a".repeat(2001)],
    ])("rejects %s", (_label, value) => {
        expect(safeCallbackUrl(value)).toBeNull();
    });
});
