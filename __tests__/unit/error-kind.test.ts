import { describe, it, expect } from "vitest";
import { errorKind } from "@/lib/error-kind";
import { SettingError } from "@/lib/setting-error";
import { codeOf, sourceFiles } from "../helpers/source-code";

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

    // A made-up secret that looks like a name or a code.
    it.each<[string, object, string]>([
        ["a name",                   { name: "FakeSecret123" },                                                             "Error"],
        ["a code",                   { code: "FAKE_SECRET_123" },                                                           "Error"],
        ["a code like one of ours",  { code: "ERR_FAKE_SECRET" },                                                           "Error"],
        ["a code of a failed start", { name: "PrismaClientInitializationError", errorCode: "FAKE_SECRET" },                 "PrismaClientInitializationError"],
        ["a state of PostgreSQL",    { name: "PrismaClientKnownRequestError", code: "P2010", meta: { code: "FAKE1" } },     "PrismaClientKnownRequestError P2010"],
        ["a status",                 { name: "TmdbHttpError", status: "FAKE_SECRET" },                                      "TmdbHttpError"],
        ["a number as a status",     { name: "TmdbHttpError", status: 123456 },                                             "TmdbHttpError"],
        ["a status of another class", { status: 503 },                                                                      "Error"],
    ])("a secret in %s is not repeated, though it looks harmless", (_where, fields, kind) => {
        expect(errorKind(Object.assign(new Error("x"), fields))).toBe(kind);
    });

    it.each<[string, string, object, string]>([
        ["the code of a failed connection", "x", { name: "PrismaClientInitializationError", errorCode: "P1001" }, "PrismaClientInitializationError P1001"],
        ["the same, when only the text has it", "Can't reach database server at `db.internal.example:5432`", { name: "PrismaClientInitializationError" }, "PrismaClientInitializationError P1001"],
        ["refused credentials", "Authentication failed against database server, the provided database credentials for `app` are not valid.", { name: "PrismaClientInitializationError" }, "PrismaClientInitializationError P1000"],
        ["a database that is not there", "\nInvalid `prisma.user.count()` invocation:\n\n\nDatabase `FAKE` does not exist", { name: "PrismaClientInitializationError" }, "PrismaClientInitializationError P1003"],
        ["the state of a raw query", "x", { name: "PrismaClientKnownRequestError", code: "P2010", meta: { code: "42P01", message: "person@example.com" } }, "PrismaClientKnownRequestError P2010 42P01"],
        ["the state of any other query", 'QueryError(PostgresError { code: "57014", message: "person@example.com", severity: "ERROR" })', { name: "PrismaClientUnknownRequestError" }, "PrismaClientUnknownRequestError 57014"],
        ["the status of an answer of TMDb", "x", { name: "TmdbHttpError", status: 503 }, "TmdbHttpError 503"],
    ])("says what is needed to find the reason: %s", (_what, message, fields, kind) => {
        expect(errorKind(Object.assign(new Error(message), fields))).toBe(kind);
    });

    it("the words of a connection error inside a query do not make it one", () => {
        expect(errorKind(Object.assign(new Error("{ title: \"Can't reach database server\" }"), { name: "PrismaClientValidationError" }))).toBe("PrismaClientValidationError");
    });

    it("a wrong setting is the one error whose text is said: it is written for the log", () => {
        const err = new SettingError("[env] Invalid SOME_LIMIT. A whole number is expected.");
        err.message = `FAKE before: ${err.message}`;                  // as Next.js does with a failed start

        expect(errorKind(err)).toBe("SettingError: [env] Invalid SOME_LIMIT. A whole number is expected.");
    });

    it("the text is the one it was made with: nobody can put another in its place", () => {
        const err = new SettingError("[env] SOME_LIMIT is not set");
        const [mark] = Object.getOwnPropertySymbols(err);

        expect(Reflect.set(err, mark, "FAKE")).toBe(false);
        expect(Reflect.defineProperty(err, mark, { value: "FAKE" })).toBe(false);
        expect(Reflect.deleteProperty(err, mark)).toBe(false);
        expect(errorKind(err)).toBe("SettingError: [env] SOME_LIMIT is not set");
    });

    it("an error that only calls itself one keeps its text to itself", () => {
        expect(errorKind(Object.assign(new Error("FAKE"), { name: "SettingError", TEXT: "FAKE", "movienest.settingError": "FAKE" }))).toBe("SettingError");
    });

    it("every class of error that the app names is known: otherwise the log would call it \"Error\"", () => {
        const names = ["app", "lib"].flatMap(sourceFiles).flatMap((file) => [...codeOf(file).matchAll(/\.name\s*=\s*["'](\w+)["']/g)].map((found) => found[1]));

        expect(names.length).toBeGreaterThan(0);
        expect(names.filter((name) => errorKind(Object.assign(new Error("x"), { name })) !== name)).toEqual([]);
    });

    it("what is not an error has no kind", () => {
        for (const value of [undefined, null, "person@example.com", 42, { message: "person@example.com" }]) {
            expect(errorKind(value)).toBe("unknown error");
        }
    });
});
