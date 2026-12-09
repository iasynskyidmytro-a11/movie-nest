/**
 * What an error was, for a log line: its class and, when it has one, its
 * code. Never its message: that is text others wrote around our data (the
 * database's address, a query's values - an email address among them - or
 * a mail server's answer naming the recipient), so logging it leaks
 * whatever was inside. The class and the code are enough to tell what went
 * wrong and to search for.
 */
const SAFE_WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export function errorKind(err: unknown): string {
    if (!(err instanceof Error)) return "unknown error";
    const name = SAFE_WORD.test(err.name) ? err.name : "Error";
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" && SAFE_WORD.test(code) ? `${name} ${code}` : name;
}
