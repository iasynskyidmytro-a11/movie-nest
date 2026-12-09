import { describe, it, expect } from "vitest";
import { errorKind } from "@/lib/error-kind";

// What an error was, for a log line: its class and its code. Never its
// message - a message is text somebody else wrote around our data.

describe("errorKind", () => {
    it("names the class of an error", () => {
        expect(errorKind(new TypeError("whatever"))).toBe("TypeError");
        expect(errorKind(new Error("whatever"))).toBe("Error");
    });

    it("adds the code when the error has one", () => {
        expect(errorKind(Object.assign(new Error("x"), { name: "PrismaClientKnownRequestError", code: "P2002" }))).toBe("PrismaClientKnownRequestError P2002");
        expect(errorKind(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe("Error ECONNREFUSED");
    });

    it("never repeats the message - whatever is inside it", () => {
        const err = Object.assign(
            new Error('Invalid `prisma.emailSignIn.upsert()` invocation: { where: { emailNormalized: "person@example.com" } } at db.internal.example:5432'),
            { name: "PrismaClientValidationError" },
        );

        expect(errorKind(err)).toBe("PrismaClientValidationError");
    });

    it("a class name or a code that is not a plain word is not repeated either", () => {
        expect(errorKind(Object.assign(new Error("x"), { name: "person@example.com said no" }))).toBe("Error");
        expect(errorKind(Object.assign(new Error("x"), { code: "550 5.1.1 <person@example.com>" }))).toBe("Error");
        expect(errorKind(Object.assign(new Error("x"), { code: 550 }))).toBe("Error");
    });

    it("what is not an error has no kind", () => {
        for (const value of [undefined, null, "person@example.com", 42, { message: "person@example.com" }]) {
            expect(errorKind(value)).toBe("unknown error");
        }
    });
});
