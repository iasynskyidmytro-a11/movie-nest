import { Prisma } from "@prisma/client";
import { errorKind, errorParts, isError, readField } from "@/lib/error-kind";
import { settingErrorText } from "@/lib/setting-error";
import type { BuiltPlace } from "@/lib/source-position";

/**
 * What is known of an error and may be shown: words of ours, names out of the
 * schema of the database, and places in our source. The text of an error is
 * read here to choose among them. No part of it is handed on: others wrote it
 * around our data (`lib/error-kind.ts`).
 */
type ErrorDetails = {
    /** The class and the code, and those of its cause after "<". */
    kind: string;
    /** What that means, or null when the kind says it all. */
    description: string | null;
    /** The call of Prisma that failed, such as "userMedia.findMany". */
    query: string | null;
    /** Where the error came through, the nearest place first, as its stack names them: they are only for `lib/source-position.ts`. */
    places: BuiltPlace[];
};

export function errorDetails(err: unknown): ErrorDetails {
    const cause = readField(err, "cause");
    const errors = isError(cause) ? [err, cause] : [err];
    return {
        kind:        errors.map(errorKind).join(" < "),
        description: [...new Set(errors.map(descriptionOf))].filter((words) => words !== null).join(": ") || null,
        query:       errors.map(queryOf).find((query) => query !== null) ?? null,
        places:      placesOf(err),
    };
}

/** The kind and what it means, in one line: what may be said of an error where its places are of no use. */
export function reasonOf(err: unknown): string {
    const { kind, description } = errorDetails(err);
    return description === null ? kind : `${kind} - ${description}`;
}

// ── what it means ────────────────────────────────────────────────────────────

/** The states of PostgreSQL. One says more than the code of Prisma beside it. */
const BY_STATE = new Map([
    ["22001", "a value is too long for its column"],
    ["22P02", "a value does not have the form of its column"],
    ["23502", "a required value is missing"],
    ["23503", "a row that is referred to does not exist, or is still in use"],
    ["23505", "a value that has to be unique exists already"],
    ["23514", "a value breaks a rule of its table"],
    ["25006", "the database takes no changes at the moment"],
    ["40001", "two changes at the same time got in each other's way"],
    ["40P01", "two changes at the same time waited for each other"],
    ["42501", "the database user has no right to do this"],
    ["42601", "the statement cannot be read by PostgreSQL"],
    ["42703", "a column is missing: a migration may not have been applied"],
    ["42883", "a function of the database is missing: a migration may not have been applied"],
    ["42P01", "a table is missing: a migration may not have been applied"],
    ["53100", "the disk of the database is full"],
    ["53200", "the database is out of memory"],
    ["53300", "the database has no free connection"],
    ["55P03", "a lock could not be had"],
    ["57014", "PostgreSQL cancelled the statement, usually at its time limit"],
    ["57P01", "the database server ended the connection, as it does when it stops"],
    ["57P03", "the database is not ready to take connections"],
]);

const BY_CODE = new Map([
    // Prisma
    ["P1000", "the database refuses the user or the password"],
    ["P1001", "the database server cannot be reached"],
    ["P1002", "the database server did not answer in time"],
    ["P1003", "the database does not exist"],
    ["P1008", "the database did not answer in time"],
    ["P1010", "the database refuses the user"],
    ["P1017", "the database closed the connection"],
    ["P2000", "a value is too long for its column"],
    ["P2002", "a value that has to be unique exists already"],
    ["P2003", "a row that is referred to does not exist, or is still in use"],
    ["P2011", "a required value is missing"],
    ["P2014", "the change would break a required relation"],
    ["P2021", "a table is missing: a migration may not have been applied"],
    ["P2022", "a column is missing: a migration may not have been applied"],
    ["P2023", "a stored value does not have the form of its column"],
    ["P2024", "no connection of the pool became free in time"],
    ["P2025", "a row that has to exist was not found"],
    ["P2028", "the transaction could not be started or had ended already"],
    ["P2034", "two changes at the same time got in each other's way"],
    ["P2037", "the database has no free connection"],
    // the system and the network
    ["EACCES", "the system does not allow it"],
    ["EPERM", "the system does not allow it"],
    ["ENOENT", "a file is missing"],
    ["ENOSPC", "the disk is full"],
    ["EMFILE", "too many files are open"],
    ["ECONNREFUSED", "the connection was refused"],
    ["ECONNRESET", "the connection was broken off"],
    ["EPIPE", "the connection was broken off"],
    ["ENOTFOUND", "the name of the server was not found"],
    ["EAI_AGAIN", "the name of the server could not be looked up"],
    ["EHOSTUNREACH", "the server cannot be reached"],
    ["ENETUNREACH", "the network cannot be reached"],
    ["ETIMEDOUT", "the server did not answer in time"],
    ["UND_ERR_BODY_TIMEOUT", "the answer stopped in the middle"],
    ["UND_ERR_CONNECT_TIMEOUT", "the connection was not made in time"],
    ["UND_ERR_HEADERS_TIMEOUT", "the server did not answer in time"],
    ["UND_ERR_SOCKET", "the connection was broken off"],
    ["CERT_HAS_EXPIRED", "the certificate of the server has expired"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "the certificate of the server is for another name"],
    ["ERR_INVALID_URL", "an address cannot be read"],
]);

const BY_NAME = new Map([
    ["ClientAddressUnavailableError", "the network address of the caller is not known"],
    ["PrismaClientRustPanicError", "the engine of Prisma has crashed"],
    ["PrismaClientValidationError", "Prisma refuses the arguments of a query"],
    ["RateLimitStoreTimeout", "timed out: no answer from the database"],
    ["TmdbTimeoutError", "timed out: no complete answer from TMDb"],
    ["UnreadableTmdbAnswerError", "an answer of TMDb does not have the form that is expected"],
]);

/** What JavaScript itself and our own time limits say, recognised by their fixed words. */
const BY_TEXT: ReadonlyArray<readonly [names: readonly string[], RegExp, string]> = [
    [["TypeError"], /^Cannot read properties of undefined\b/, "a property of undefined is read"],
    [["TypeError"], /^Cannot read properties of null\b/, "a property of null is read"],
    [["TypeError"], /^Cannot set properties of (?:undefined|null)\b/, "a property of undefined or null is written"],
    [["TypeError"], /^Cannot destructure /, "undefined or null is taken apart"],
    [["TypeError"], / is not a function\b/, "something is called that is no function"],
    [["TypeError"], / is not iterable\b/, "something is gone through that is no list"],
    [["TypeError"], /^fetch failed$/, "a request to another server failed"],
    [["TypeError"], /^Body (?:is unusable|has already been read)/, "the body of a request or an answer is read twice"],
    [["ReferenceError"], / is not defined$/, "a name is used that does not exist"],
    [["ReferenceError"], / before initialization$/, "a name is used before it has a value"],
    [["RangeError"], /^Maximum call stack size exceeded$/, "functions call each other without an end"],
    [["RangeError"], /^Invalid time value$/, "an impossible date is turned into text"],
    [["SyntaxError"], /\bJSON\b/, "a text is not JSON"],
    [["Error"], /^no answer from the database in \d+ ms\b/, "timed out: no answer from the database"],
];

function tmdbSays(status: number): string {
    if (status === 401 || status === 403) return "TMDb refuses the token";
    if (status === 404) return "TMDb does not have it";
    if (status === 429) return "TMDb takes no more requests for now";
    return status >= 500 ? "TMDb has a failure of its own" : "TMDb refuses the request";
}

function descriptionOf(err: unknown): string | null {
    const parts = errorParts(err);
    // The text of a wrong setting is in its kind already.
    if (parts === null || settingErrorText(err) !== null) return null;
    const { name, code = "", state = "", status } = parts;
    const known = BY_STATE.get(state) ?? BY_CODE.get(code) ?? BY_NAME.get(name);
    if (known) return known;
    if (status !== undefined) return tmdbSays(status);
    const message = readField(err, "message");
    if (typeof message !== "string") return null;
    return BY_TEXT.find(([names, form]) => names.includes(name) && form.test(message))?.[2] ?? null;
}

// ── the call of Prisma ───────────────────────────────────────────────────────

const MODELS = new Set(Object.keys(Prisma.ModelName).map((model) => model[0].toLowerCase() + model.slice(1)));
const METHODS = new Set([
    "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "create", "createMany",
    "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany", "count",
    "aggregate", "groupBy",
]);
const RAW_METHODS = new Set(["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe"]);

/** Prisma begins the text of a failed query with "Invalid `prisma.user.findMany()` invocation". */
function queryOf(err: unknown): string | null {
    if (!errorParts(err)?.name.startsWith("PrismaClient")) return null;
    const message = readField(err, "message");
    if (typeof message !== "string") return null;
    const [, model, method] = /^\s*Invalid `\w+\.(?:(\w+)\.)?(\$?\w+)\(\)` invocation/.exec(message) ?? [];
    if (model === undefined) return RAW_METHODS.has(method) ? method : null;
    return MODELS.has(model) && METHODS.has(method) ? `${model}.${method}` : null;
}

// ── where ────────────────────────────────────────────────────────────────────

// Whoever makes an error can write any stack, and these limits are for such a
// one: Node.js itself records ten frames, those of the libraries among them
// (`Error.stackTraceLimit`). To take a very long line apart would hold the
// server for seconds.
export const MAX_FRAMES = 15;
const MAX_LINES = 100, MAX_LINE_LENGTH = 1000;

/** The frames of a stack that name a file. A stack begins with the message, which can look like a frame: only what follows it counts. */
function placesOf(err: unknown): BuiltPlace[] {
    const stack = readField(err, "stack");
    const message = readField(err, "message");
    if (typeof stack !== "string" || typeof message !== "string") return [];
    const start = stack.indexOf(message);
    if (start < 0) return [];

    // "at f (file:1:2)", "at file:1:2", and both with "async": the functions of a
    // minified build often have no name.
    return stack.slice(start + message.length).split("\n", MAX_LINES).flatMap((frame) => {
        if (frame.length > MAX_LINE_LENGTH) return [];
        const [, file, line, column] = /^\s+at (?:async )?(?:.*? \()?(.+):(\d{1,7}):(\d{1,7})\)?$/.exec(frame) ?? [];
        return file ? [{ file, line: Number(line), column: Number(column) }] : [];
    });
}
