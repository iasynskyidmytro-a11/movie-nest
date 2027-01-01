import { errorParts, isError, readField, type ErrorParts } from "@/lib/error-kind";
import type { Subsystem } from "@/lib/monitoring/counter-names";

/**
 * Whose failure an error is. Only one of the code itself ("app") becomes an
 * incident. The others are counted: they are no mistake of the place that met them.
 */

/** No connection, or a database that does not take work: Prisma's codes and the states of PostgreSQL. */
const DATABASE_CODE  = /^P(?:10\d\d|2024|2028|2037)$/;
const DATABASE_STATE = /^(?:08|53|57P|25006)/;
const DATABASE_NAMES = new Set([
    "PrismaClientInitializationError", "RateLimitStoreTimeout",
    // They say that the database could not be asked, and their cause says why.
    "SessionStoreUnavailableError", "RateLimitUnavailableError",
]);

const TMDB_NAMES = new Set(["TmdbHttpError", "TmdbTimeoutError", "UnreadableTmdbAnswerError"]);

/** A sign-in that Google or the visitor broke off, a cookie or a link that is not ours. */
const SIGN_IN_NAME = /^(?:OAuthCallbackError|OPError|RPError|AccountNotLinkedError|InvalidCallbackUrl|JOSE\w+|JW[EKST]\w+)$/;
/** The body of a request ended in the middle. */
const BROKEN_OFF = new Set(["ECONNRESET", "ECONNABORTED", "EPIPE", "ABORT_ERR", "ERR_STREAM_PREMATURE_CLOSE"]);

const isVisitors = ({ name, code }: ErrorParts) =>
    SIGN_IN_NAME.test(name) || name === "AbortError" || code === "INVALID_CALLBACK_URL_ERROR" || BROKEN_OFF.has(code ?? "");

/** `isTmdbs`: whether an error is known to come from asking TMDb. */
export function subsystemOf(err: unknown, isTmdbs: (err: object) => boolean): Subsystem {
    const errors = [err, readField(err, "cause")].filter(isError);
    const parts = errors.map(errorParts).filter((part) => part !== null);
    if (errors.some(isTmdbs) || parts.some(({ name }) => TMDB_NAMES.has(name))) return "tmdb";
    if (parts.some(({ name }) => name === "MailSendError")) return "mail";
    if (parts.some(({ code = "", state = "" }) => DATABASE_CODE.test(code) || DATABASE_STATE.test(state))) return "database";
    // PostgreSQL or Prisma answered, and refused what was asked.
    if (parts.some(({ code = "", state }) => state !== undefined || /^P\d{4}$/.test(code))) return "app";
    if (parts.some(isVisitors)) return "visitor";
    const [first, last] = [parts[0], parts.at(-1)];
    if (last && DATABASE_NAMES.has(last.name)) return "database";
    // Our own time limit is a plain "Error" behind one of them.
    return first && DATABASE_NAMES.has(first.name) && last?.name === "Error" ? "database" : "app";
}
