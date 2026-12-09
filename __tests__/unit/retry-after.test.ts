import { describe, it, expect } from "vitest";
import {
    isSignInEmailLimitCode,
    readRetryAfterSeconds,
    retryAfterSeconds,
    signInEmailLimitMessage,
    waitPhrase,
} from "@/lib/retry-after";

const MIN = 60;

describe("retryAfterSeconds - milliseconds to whole seconds, rounded up", () => {
    it.each([
        [1, 1],
        [999, 1],
        [1000, 1],
        [1001, 2],
        [59_999, 60],
        [60_000, 60],
        [3_600_000, 3600],
    ])("%i ms -> %i s", (ms, seconds) => {
        expect(retryAfterSeconds(ms)).toBe(seconds);
    });

    it.each([null, undefined, 0, -1, -5000, Number.NaN, Number.POSITIVE_INFINITY])(
        "no usable time (%s): null, never a number",
        (ms) => {
            expect(retryAfterSeconds(ms as number | null | undefined)).toBeNull();
        },
    );
});

describe("waitPhrase - seconds to minutes, rounded up", () => {
    it.each([
        [1,            "in 1 minute"],
        [30,           "in 1 minute"],
        [59,           "in 1 minute"],
        [60,           "in 1 minute"],
        [61,           "in 2 minutes"],
        [119,          "in 2 minutes"],
        [120,          "in 2 minutes"],
        [121,          "in 3 minutes"],
        [22 * MIN + 1, "in 23 minutes"],
        [23 * MIN,     "in 23 minutes"],
        [59 * MIN + 1, "in 60 minutes"],
        [60 * MIN,     "in 60 minutes"],
    ])("%i s -> %s", (seconds, phrase) => {
        expect(waitPhrase(seconds)).toBe(phrase);
    });

    it("never names a time that is too early: the minutes cover the seconds", () => {
        for (let seconds = 1; seconds <= 3600; seconds++) {
            const minutes = Number(/in (\d+) minute/.exec(waitPhrase(seconds))![1]);
            expect(minutes * 60).toBeGreaterThanOrEqual(seconds);
            expect((minutes - 1) * 60).toBeLessThan(seconds);
        }
    });

    it("singular only for one", () => {
        expect(waitPhrase(60)).not.toMatch(/minutes/);
        expect(waitPhrase(61)).toMatch(/minutes$/);
    });
});

describe("readRetryAfterSeconds - what a reply said, or nothing", () => {
    it.each([
        [1380, 1380],
        [1, 1],
        ["1380", 1380],
        [" 60 ", 60],
        [86_400, 86_400],
    ])("accepts %j", (value, seconds) => {
        expect(readRetryAfterSeconds(value)).toBe(seconds);
    });

    it.each([
        null, undefined, "", "soon", "12.5", 12.5, 0, "0", -5, "-5", 86_401, "9999999",
        Number.NaN, Number.POSITIVE_INFINITY, true, {}, [],
        "Fri, 27 Nov 2026 10:00:00 GMT",          // the date form of the header is not used here
    ])("rejects %j: null, so that no number is shown", (value) => {
        expect(readRetryAfterSeconds(value)).toBeNull();
    });
});

describe("signInEmailLimitMessage", () => {
    it("too many emails, with a time", () => {
        expect(signInEmailLimitMessage("too_many_emails", 23 * MIN))
            .toBe("Too many sign-in emails were requested. You can request another one in 23 minutes.");
        expect(signInEmailLimitMessage("too_many_emails", 45))
            .toBe("Too many sign-in emails were requested. You can request another one in 1 minute.");
    });

    it("too many wrong codes, with a time: it is the NEW CODE that has to wait", () => {
        expect(signInEmailLimitMessage("too_many_wrong_codes", 23 * MIN))
            .toBe("Too many wrong codes were entered for this address. You can request a new code in 23 minutes.");
    });

    it("without a time: no number at all", () => {
        for (const code of ["too_many_emails", "too_many_wrong_codes"] as const) {
            const text = signInEmailLimitMessage(code, null);
            expect(text).toMatch(/Please try again later\.$/);
            expect(text).not.toMatch(/\d/);
        }
    });

    it("says nothing about who asked or which limit it was", () => {
        // 23 minutes, so that the limits' own figures (5, 10) cannot appear by chance.
        const text = signInEmailLimitMessage("too_many_emails", 23 * MIN);
        expect(text).not.toMatch(/\byou('ve| have)\b/i);
        expect(text).not.toMatch(/\bIP\b|network|per hour|\b5\b|\b10\b/i);
    });

    it("a plain hyphen at most - no long dash in text a person reads", () => {
        for (const code of ["too_many_emails", "too_many_wrong_codes"] as const) {
            for (const seconds of [null, 60, 1380]) {
                expect(signInEmailLimitMessage(code, seconds)).not.toMatch(/[‒-―]/);
            }
        }
    });
});

describe("isSignInEmailLimitCode", () => {
    it("knows the two reasons and nothing else", () => {
        expect(isSignInEmailLimitCode("too_many_emails")).toBe(true);
        expect(isSignInEmailLimitCode("too_many_wrong_codes")).toBe(true);
        for (const other of [undefined, null, "", "rate_limit", 429, {}]) expect(isSignInEmailLimitCode(other)).toBe(false);
    });
});
