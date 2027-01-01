import { describe, it, expect } from "vitest";
import { subsystemOf } from "@/lib/monitoring/subsystem";

/** Whose failure an error is: one of the code alone becomes an incident. */

const error = (name: string, fields: object = {}) => Object.assign(new Error("x"), { name, ...fields });
const none = () => false;

describe("whose failure an error is", () => {
    it.each<[string, unknown]>([
        ["a mistake of the code",                              error("TypeError")],
        ["a value that has to be unique",                      error("PrismaClientKnownRequestError", { code: "P2002" })],
        ["a statement that runs out of its time",              error("PrismaClientKnownRequestError", { code: "P2010", meta: { code: "57014" } })],
        ["a table that is missing",                            error("PrismaClientKnownRequestError", { code: "P2021" })],
        ["arguments that Prisma refuses",                      error("PrismaClientValidationError")],
        ["a wrong setting",                                    error("SettingError")],
        ["a sign-in that the database refused for its values", error("SessionStoreUnavailableError", { cause: error("PrismaClientKnownRequestError", { code: "P2002" }) })],
        ["something that is no error",                         "text"],
        ["nothing",                                            undefined],
        ["another server that is not TMDb",                    error("TypeError", { cause: error("Error", { code: "ECONNREFUSED" }) })],
    ])("%s is the code's", (_what, err) => {
        expect(subsystemOf(err, none)).toBe("app");
    });

    it.each<[string, unknown]>([
        ["a server that cannot be reached",       error("PrismaClientInitializationError", { errorCode: "P1001" })],
        ["one that says so in its text alone",    error("PrismaClientInitializationError")],
        ["no free connection of the pool",        error("PrismaClientKnownRequestError", { code: "P2024" })],
        ["a transaction that did not start",      error("PrismaClientKnownRequestError", { code: "P2028" })],
        ["a server that stops",                   error("PrismaClientKnownRequestError", { code: "P2010", meta: { code: "57P01" } })],
        ["a server that takes no changes",        error("PrismaClientKnownRequestError", { code: "P2010", meta: { code: "25006" } })],
        ["a full disk",                           error("PrismaClientKnownRequestError", { code: "P2010", meta: { code: "53100" } })],
        ["sessions that cannot be read",          error("SessionStoreUnavailableError", { cause: error("PrismaClientInitializationError", { errorCode: "P1001" }) })],
        ["sessions that do not answer in time",   error("SessionStoreUnavailableError", { cause: new Error("no answer from the database in 2000 ms") })],
        ["a limiter that has no answer",          error("RateLimitUnavailableError", { cause: error("RateLimitStoreTimeout") })],
    ])("%s is the database's", (_what, err) => {
        expect(subsystemOf(err, none)).toBe("database");
    });

    it.each(["TmdbHttpError", "TmdbTimeoutError", "UnreadableTmdbAnswerError"])("%s is TMDb's, also behind another error", (name) => {
        expect(subsystemOf(error(name), none)).toBe("tmdb");
        expect(subsystemOf(error("Error", { cause: error(name) }), none)).toBe("tmdb");
    });

    it("a failed connection is TMDb's when the client of TMDb noted it", () => {
        const failed = error("TypeError", { cause: error("Error", { code: "ECONNRESET" }) });

        expect(subsystemOf(failed, (one) => one === failed)).toBe("tmdb");
        expect(subsystemOf(error("Error", { cause: failed }), (one) => one === failed)).toBe("tmdb");
    });

    it("a mail that was not sent is counted as one", () => {
        expect(subsystemOf(error("MailSendError"), none)).toBe("mail");
    });

    it.each<[string, unknown]>([
        ["a sign-in broken off at Google",        error("OAuthCallbackError")],
        ["an answer of Google that does not fit", error("Error", { cause: error("RPError") })],
        ["a cookie that cannot be read",          error("JWEDecryptionFailed", { code: "ERR_JWE_DECRYPTION_FAILED" })],
        ["a sign-in token that is too old",       error("JWTExpired", { code: "ERR_JWT_EXPIRED" })],
        ["a body that ends in the middle",        error("Error", { code: "ECONNRESET" })],
        ["a request that was given up",           error("AbortError")],
    ])("%s is the visitor's", (_what, err) => {
        expect(subsystemOf(err, none)).toBe("visitor");
    });
});
