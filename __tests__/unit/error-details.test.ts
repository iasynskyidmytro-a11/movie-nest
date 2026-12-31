import { describe, it, expect } from "vitest";
import { errorDetails } from "@/lib/error-details";
import { SettingError } from "@/lib/setting-error";

/**
 * What an error means, in words of ours, and which call of Prisma failed. Every
 * made-up secret has FAKE in it. Where the error arose: `source-position.test.ts`.
 */

const error = (name: string, message: string, fields: object = {}) => Object.assign(new Error(message), { name }, fields);
const thrownBy = (run: () => unknown): unknown => { try { return run(); } catch (err) { return err; } };

describe("the description", () => {
    // The first five are made by JavaScript itself: its words can change with Node.js.
    it.each<[string, unknown]>([
        ["a property of undefined is read",              thrownBy(() => (undefined as unknown as { FAKE: number }).FAKE)],
        ["something is called that is no function",      thrownBy(() => ({} as { FAKE: () => void }).FAKE())],
        ["something is gone through that is no list",    thrownBy(() => new Set(12 as unknown as []))],
        ["a text is not JSON",                           thrownBy(() => JSON.parse("FAKE") as unknown)],
        ["an impossible date is turned into text",       thrownBy(() => new Date("FAKE").toISOString())],
        ["the database server cannot be reached",        error("PrismaClientInitializationError", "Can't reach database server at `FAKE:5432`")],
        ["a value that has to be unique exists already", error("PrismaClientKnownRequestError", "FAKE", { code: "P2002", meta: { target: ["FAKE"] } })],
        ["Prisma refuses the arguments of a query",      error("PrismaClientValidationError", "FAKE")],
        ["TMDb takes no more requests for now",          error("TmdbHttpError", "FAKE", { status: 429 })],
        ["TMDb has a failure of its own",                error("TmdbHttpError", "FAKE", { status: 503 })],
        ["timed out: no answer from the database",       new Error("no answer from the database in 3000 ms")],
    ])("%s", (words, err) => {
        expect(errorDetails(err).description).toBe(words);
    });

    it("the state of PostgreSQL says more than the code of Prisma beside it", () => {
        const err = error("PrismaClientKnownRequestError", "FAKE", { code: "P2010", meta: { code: "42P01" } });

        expect(errorDetails(err).description).toBe("a table is missing: a migration may not have been applied");
    });

    it("the error and its cause, one after the other; the same words once", () => {
        const refused = error("Error", "connect ECONNREFUSED FAKE:443", { code: "ECONNREFUSED" });
        const missing = () => error("PrismaClientKnownRequestError", "FAKE", { code: "P2025" });

        expect(errorDetails(new TypeError("fetch failed", { cause: refused })).description).toBe("a request to another server failed: the connection was refused");
        expect(errorDetails(Object.assign(missing(), { cause: missing() })).description).toBe("a row that has to exist was not found");
    });

    it.each<[string, unknown]>([
        ["an error of our own without a phrase", new Error("FAKE")],
        ["a phrase in the middle of a text",     new Error("FAKE no answer from the database in 3000 ms")],
        ["the words of another class",           new Error("Cannot read properties of undefined (reading 'FAKE')")],
        ["a wrong setting: its text is the kind", new SettingError("[env] SOME_LIMIT is not set")],
        ["what is no error",                     "FAKE"],
    ])("%s has none", (_what, err) => {
        expect(errorDetails(err).description).toBeNull();
    });
});

describe("the call of Prisma", () => {
    const failed = (call: string, name = "PrismaClientKnownRequestError") => error(name, `\nInvalid \`${call}\` invocation:\n\n\nFAKE`);

    it.each([
        ["prisma.userMedia.findMany()", "userMedia.findMany"],
        ["prisma.mediaItem.upsert()",   "mediaItem.upsert"],
        ["prisma.$queryRaw()",          "$queryRaw"],
    ])("%s", (call, query) => {
        expect(errorDetails(failed(call)).query).toBe(query);
    });

    it("the one of the cause, when the error itself has none", () => {
        expect(errorDetails(new Error("FAKE", { cause: failed("prisma.userSession.findUnique()") })).query).toBe("userSession.findUnique");
    });

    it.each<[string, unknown]>([
        ["a model that the schema does not have",   failed("prisma.fakeSecret.findMany()")],
        ["a method that Prisma does not have",      failed("prisma.user.fakeSecret()")],
        ["a raw method that Prisma does not have",  failed("prisma.$fakeSecret()")],
        ["an error that is not of Prisma",          failed("prisma.user.findMany()", "Error")],
        ["the words further on in the text",        error("PrismaClientValidationError", "FAKE\nInvalid `prisma.user.findMany()` invocation")],
        ["a text without a call",                   error("PrismaClientInitializationError", "Can't reach database server at `FAKE`")],
    ])("%s: none", (_what, err) => {
        expect(errorDetails(err).query).toBeNull();
    });
});
