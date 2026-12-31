import { settingErrorText } from "@/lib/setting-error";

/**
 * What an error was, for a log line: its class, its code and, where there is
 * one, the state PostgreSQL gave or the HTTP status of TMDb. Never its
 * message: that is text others wrote around our data (the database's address,
 * a query's values - an email address among them - or a mail server's answer
 * naming the recipient), so logging it leaks whatever was inside. The one
 * exception is a `SettingError`, whose text is written for the log.
 *
 * Any other field can hold such text too. So a class or a code is printed only
 * when it is on a list here or has a form that leaves no room for text; an
 * error of an unknown class is an "Error".
 */
const CLASSES = new Set([
    // JavaScript, the web platform
    "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "URIError", "EvalError", "AggregateError",
    "AbortError", "TimeoutError",
    // the app
    "AdultTitleError", "ClientAddressUnavailableError", "MailSendError", "RateLimitStoreTimeout", "RateLimitUnavailableError",
    "SessionRevokedError", "SessionStoreUnavailableError", "SettingError", "TmdbHttpError",
    "TmdbRequestRefusedError", "TmdbTimeoutError",
    "UnreadableTmdbAnswerError",
    // Prisma
    "PrismaClientInitializationError", "PrismaClientKnownRequestError", "PrismaClientRustPanicError",
    "PrismaClientUnknownRequestError", "PrismaClientValidationError",
    // fetch
    "BodyTimeoutError", "ConnectTimeoutError", "HeadersTimeoutError", "SocketError",
    // NextAuth, its adapter and its OAuth client
    "AccountNotLinkedError", "CreateUserError", "GetUserByAccountError", "GetUserByEmailError", "GetUserError",
    "InvalidCallbackUrl", "LinkAccountError", "MissingAPIRouteError", "MissingAdapterError",
    "MissingAdapterMethodsError", "MissingAuthorizeError", "MissingSecretError", "OAuthCallbackError", "OPError",
    "RPError", "UnknownError", "UnsupportedStrategyError", "UpdateUserError",
    // the token in the cookie of a session
    "JOSEAlgNotAllowed", "JOSEError", "JOSENotSupported", "JWEDecompressionFailed", "JWEDecryptionFailed",
    "JWEInvalid", "JWKInvalid", "JWKSInvalid", "JWKSMultipleMatchingKeys", "JWKSNoMatchingKey", "JWKSTimeout",
    "JWSInvalid", "JWSSignatureVerificationFailed", "JWTClaimValidationFailed", "JWTExpired", "JWTInvalid",
]);

const PRISMA_CODE = /^P\d{4}$/;
const CODES = new Set([
    // the system and the network
    "EACCES", "EADDRINUSE", "EADDRNOTAVAIL", "EAI_AGAIN", "ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EEXIST",
    "EHOSTDOWN", "EHOSTUNREACH", "EMFILE", "ENETDOWN", "ENETUNREACH", "ENOENT", "ENOMEM", "ENOSPC", "ENOTFOUND", "EPERM", "EPIPE",
    "EPROTO", "ETIMEDOUT",
    // Node.js
    "ABORT_ERR", "ERR_BODY_ALREADY_USED", "ERR_HTTP_HEADERS_SENT", "ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE",
    "ERR_INVALID_CHAR", "ERR_INVALID_STATE", "ERR_INVALID_URL", "ERR_MODULE_NOT_FOUND", "ERR_OUT_OF_RANGE",
    "ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_WRITE_AFTER_END", "MODULE_NOT_FOUND",
    // TLS
    "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_SSL_WRONG_VERSION_NUMBER",
    "ERR_TLS_CERT_ALTNAME_INVALID", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    // fetch
    "UND_ERR_ABORTED", "UND_ERR_BODY_TIMEOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET",
    // mail
    "EAUTH", "ECONNECTION", "EDNS", "EENVELOPE", "EMESSAGE", "EPROTOCOL", "EREQUIRETLS", "ESOCKET", "ESTREAM", "ETLS",
    // NextAuth and the tokens of a sign-in
    "CALLBACK_CREDENTIALS_HANDLER_ERROR", "CALLBACK_CREDENTIALS_JWT_ERROR", "INVALID_CALLBACK_URL_ERROR",
    "MISSING_ADAPTER_METHODS_ERROR", "MISSING_NEXTAUTH_API_ROUTE_ERROR", "NO_SECRET",
    "ERR_JOSE_ALG_NOT_ALLOWED", "ERR_JOSE_GENERIC", "ERR_JOSE_NOT_SUPPORTED", "ERR_JWE_DECOMPRESSION_FAILED",
    "ERR_JWE_DECRYPTION_FAILED", "ERR_JWE_INVALID", "ERR_JWKS_INVALID", "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
    "ERR_JWKS_NO_MATCHING_KEY", "ERR_JWKS_TIMEOUT", "ERR_JWK_INVALID", "ERR_JWS_INVALID",
    "ERR_JWS_SIGNATURE_VERIFICATION_FAILED", "ERR_JWT_CLAIM_VALIDATION_FAILED", "ERR_JWT_EXPIRED", "ERR_JWT_INVALID",
]);

/** What the mail library names besides a code: which time limit ended a send, and the step it was at. */
const MAIL_WORDS = new Set([
    "CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT", "SOCKET_TIMEOUT",
    "API", "CONN", "EHLO", "HELO", "LHLO", "STARTTLS", "MAIL FROM", "RCPT TO", "DATA", "RSET",
    "AUTH LOGIN", "AUTH PLAIN", "AUTH CRAM-MD5", "AUTH XOAUTH2",
]);

/** A failed connection often has no code: Prisma names it in the text alone. */
const CONNECTION_PHRASES = [
    ["Can't reach database server", "P1001"],
    ["Authentication failed against database server", "P1000"],
    ["Server has closed the connection", "P1017"],
    // "Database `name` does not exist"
    ["` does not exist", "P1003"],
] as const;

/** An SQLSTATE: one of the classes of PostgreSQL, then three characters. */
const SQL_STATE = /^(?:0[0-9ABFLPZ]|2[0-8BDF]|3[489BDF]|4[024]|5[34578]|72|F0|HV|P0|XX)[0-9A-Z]\d\d$/;

/** A field of whatever was thrown: a getter or a proxy that throws has none. */
export function readField(from: unknown, field: string): unknown {
    try {
        return (from as Record<string, unknown> | null | undefined)?.[field];
    } catch {
        return undefined;
    }
}

export function isError(value: unknown): value is Error {
    try {
        return value instanceof Error;
    } catch {
        return false;
    }
}

export const isKnownCode = (value: unknown): value is string =>
    typeof value === "string" && (PRISMA_CODE.test(value) || CODES.has(value));

export const isMailWord = (value: unknown): value is string => typeof value === "string" && MAIL_WORDS.has(value);

/** The parts of a kind: each is on a list above or has a closed form. */
export type ErrorParts = { name: string; code?: string; state?: string; status?: number };

/** What an error is, part by part; null for what is no error. */
export function errorParts(err: unknown): ErrorParts | null {
    if (!isError(err)) return null;
    const given = readField(err, "name");
    const name = typeof given === "string" && CLASSES.has(given) ? given : "Error";
    const message = readField(err, "message");
    const text = typeof message === "string" ? message : "";

    let code = [readField(err, "code"), readField(err, "errorCode")].find(isKnownCode);
    let detail: unknown;
    if (name === "PrismaClientInitializationError") {
        code ??= CONNECTION_PHRASES.find(([phrase]) => text.includes(phrase))?.[1];
    } else if (name === "PrismaClientKnownRequestError") {
        detail = readField(readField(err, "meta"), "code");
    } else if (name === "PrismaClientUnknownRequestError") {
        detail = /PostgresError \{ code: "(\w{5})"/.exec(text)?.[1];
    }
    const state = typeof detail === "string" && SQL_STATE.test(detail) ? detail : undefined;

    const http = name === "TmdbHttpError" ? readField(err, "status") : undefined;
    const status = typeof http === "number" && Number.isInteger(http) && http >= 100 && http <= 599 ? http : undefined;

    return { name, code, state, status };
}

export function errorKind(err: unknown): string {
    const parts = errorParts(err);
    if (parts === null) return "unknown error";
    const setting = settingErrorText(err);
    if (setting !== null) return `SettingError: ${setting}`;
    return [parts.name, parts.code, parts.state, parts.status].filter((part) => part !== undefined).join(" ");
}
