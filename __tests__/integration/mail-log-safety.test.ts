import { describe, it, expect } from "vitest";
import { codeOf as code } from "../helpers/source-code";

// What the code that sends mail may hand to the console. Read from the
// source, so that a new log line cannot quietly bring an address, a code or
// a mail server's answer into the log. (The message of a mail error, and the
// error object, can hold the recipient's address.)

const FILES = [
    "lib/mailer.ts",
    "lib/mail-budget.ts",
    "lib/auth/email-signin.ts",
    "app/api/email-signin/request/route.ts",
    "app/api/account/delete/request/route.ts",
    "app/api/account/delete/route.ts",
];

// The files are read without their comments (`code`): the comments explain
// exactly what is not done.

/** Every `console.x( ... )` and every `logError( ... )` of a file, with its arguments. */
function consoleCalls(source: string): string[] {
    const calls: string[] = [];
    const start = /(?:console\.(?:log|info|warn|error|debug|trace)|\blogError)\(/g;
    for (let match = start.exec(source); match; match = start.exec(source)) {
        let depth = 1, i = start.lastIndex;
        let quote: string | null = null;
        for (; i < source.length && depth > 0; i++) {
            const ch = source[i];
            if (quote) {
                if (ch === "\\") i++;
                else if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
            else if (ch === "(") depth++;
            else if (ch === ")") depth--;
        }
        calls.push(source.slice(match.index, i));
    }
    return calls;
}

/**
 * Only the VALUES a call hands to the console: its arguments without the
 * words of string literals, and what stands inside `${...}` of a template.
 */
function values(call: string): string {
    return call
        .replace(/^(?:console\.\w+|logError)\(/, "")
        .replace(/`([^`]*)`/g, (_all, inside: string) => (inside.match(/\$\{[^}]*\}/g) ?? []).join(" "))
        .replace(/"[^"]*"|'[^']*'/g, "");
}

describe("the mail code and the console", () => {
    const all = FILES.flatMap((file) => consoleCalls(code(file)).map((call) => ({ file, call })));

    it("the calls that exist are the ones that were read", () => {
        expect(all.map(({ file, call }) => `${file}: ${call.replace(/\s+/g, " ")}`)).toEqual([
            'lib/mailer.ts: console.log("Email sent:", sent.messageId)',
            "lib/mail-budget.ts: console.warn(`[mail-budget] ${count} of ${limit} emails are used; the window ends at ${windowEndsAt.toISOString()}`)",
            "lib/mail-budget.ts: console.error(`[mail-budget] all ${limit} emails are used; the window ends at ${new Date(usedUpQuietUntil).toISOString()}`)",
            'lib/auth/email-signin.ts: logError("[email-signin] stale-row sweep failed", err)',
            "lib/auth/email-signin.ts: console.log(`[email-signin] DEV ONLY - code for ${issued.email}: ${issued.code}`)",
            "lib/auth/email-signin.ts: console.error(`[email-signin] Failed to send the sign-in email: ${failure.text}`)",
            'app/api/email-signin/request/route.ts: logError("Email sign-in request error", err)',
            "app/api/account/delete/request/route.ts: console.error(`[account/delete/request] Failed to send confirmation email: ${failure.text}`)",
            "app/api/account/delete/route.ts: logError(`[account/delete] a deletion is not confirmed: ${deletion}`, err)",
            'app/api/account/delete/route.ts: console.error("[account/delete] Deletion email not sent: the site sends no more emails for now")',
            'app/api/account/delete/route.ts: console.error("[account/delete] Deletion email not sent: the limit on emails could not be checked")',
            "app/api/account/delete/route.ts: console.error(`[account/delete] Failed to send deletion email: ${describeMailFailure(err).text}`)",
        ]);
    });

    it("an error reaches the console only through a function that keeps its kind and drops its text", () => {
        for (const { file, call } of all) {
            // The two allowed ways, taken out; what is left must not mention an error.
            // `logError` drops the text outside development: `log-error.test.ts`.
            const rest = values(call)
                .replace(/describeMailFailure\(err\)\.text/g, "")
                .replace(/^(.*), err\)$/, (all, where: string) => (call.startsWith("logError(") ? where : all))
                .replace(/failure\.text/g, "");
            expect(rest, `${file}: ${call}`).not.toMatch(/\berr\b|\berror\b|\.message\b|\.stack\b|\.response\b|\.rejected\b|\.cause\b/);
        }
    });

    it("no address, code, token or link is printed - with one exception that exists only in development", () => {
        const personal = /\bemail\b|\.email\b|\bcode\b|\.code\b|\btoken\b|\blink\b|confirmUrl|\bhtml\b|\bpass\b|\buser\b(?!\/)/;
        const offenders = all.filter(({ call }) => personal.test(values(call)));

        expect(offenders.map(({ file, call }) => `${file}: ${call}`)).toEqual([
            "lib/auth/email-signin.ts: console.log(`[email-signin] DEV ONLY - code for ${issued.email}: ${issued.code}`)",
        ]);
        // ...and that one line is behind the development check, which is NODE_ENV and nothing else.
        const signin = code("lib/auth/email-signin.ts");
        expect(signin).toMatch(/const isDev = process\.env\.NODE_ENV === "development";/);
        expect(signin).toMatch(/if \(isDev\) \{\s*console\.log\(`\[email-signin\] DEV ONLY/);
    });

    it("the mail library is never asked to log the conversation itself", () => {
        for (const file of FILES) expect(code(file)).not.toMatch(/\blogger\s*:|\bdebug\s*:/);
    });
});
