import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { openTestDatabase, eventually, waitingForALock, type TestDatabase } from "../helpers/test-database";

/**
 * Sign-in by emailed code against a REAL PostgreSQL: the rules that hold
 * only because PostgreSQL lets one of several statements on a row win - one
 * sign-in per code, a fixed number of tries per code and per hour, one
 * account per address. With a pretend database the test itself would decide
 * who wins. (`scripts/verify-email-signin.ts` checks the same by hand,
 * against the working database.)
 *
 * Real here: the database and `lib/auth/email-signin.ts`. No mail: a code is
 * taken from `issueEmailSignIn`, which hands it over for the email, and
 * nothing here asks for an email to be sent - if something ever did, the
 * stand-in below would fail it.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file leaves in
 * it: nothing - the pending sign-ins and the accounts of its own addresses go
 * in `afterAll`.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
// Loaded only because the sign-in code imports the limit on emails; no limit is asked here.
vi.mock("@/lib/env", () => ({}));
vi.mock("@/lib/mailer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/mailer")>()),
    sendEmail: async () => { throw new Error("a database test sends no mail"); },
}));

import {
    issueEmailSignIn,
    redeemEmailSignInByCode,
    redeemEmailSignInByToken,
    MAX_ATTEMPTS_PER_CODE,
    MAX_ATTEMPTS_PER_WINDOW,
    ATTEMPT_WINDOW_MS,
    type RedeemResult,
} from "@/lib/auth/email-signin";

vi.setConfig({ testTimeout: 30_000 });

const INVALID = { ok: false, reason: "invalid" };
const LOCKED  = { ok: false, reason: "locked" };
const EXPIRED = { ok: false, reason: "expired" };

describe("sign-in by emailed code on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;

    async function issue(email: string) {
        const issued = await issueEmailSignIn(email);
        if (!issued.ok) throw new Error(`no code was issued: ${issued.reason}`);
        return issued;
    }
    const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
    const atOnce = <T>(n: number, one: () => Promise<T>) => Promise.all(Array.from({ length: n }, one));
    const pending = (email: string) => db.raw.emailSignIn.findUnique({ where: { emailNormalized: email } });
    const accounts = (email: string) => db.raw.user.findMany({ where: { email }, select: { id: true, email: true } });

    beforeAll(async () => {
        db = await openTestDatabase("email-signin");
        vi.stubEnv("NEXTAUTH_SECRET", "a-server-secret-for-the-postgres-tests-0123456789");
    }, 180_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (db) {
            await db.raw.emailSignIn.deleteMany({ where: { email: db.addresses } }).catch(() => {});
            await db.removeUsers().catch(() => {});
            await db.close();
        }
    });

    it("the right code five times and the link from the same email five times, all at the same moment: one of the ten signs in, and there is one account", async () => {
        const email = db.address("once");
        const { code, token } = await issue(email);

        const answers = await Promise.all([
            ...Array.from({ length: MAX_ATTEMPTS_PER_CODE }, () => redeemEmailSignInByCode(email, code)),
            ...Array.from({ length: 5 }, () => redeemEmailSignInByToken(token)),
        ]);

        const [account] = await accounts(email);
        expect(answers.filter((answer) => answer.ok)).toEqual([{ ok: true, user: account }]);
        expect(answers.filter((answer) => !answer.ok)).toEqual(Array(9).fill(INVALID));
        expect(await accounts(email)).toHaveLength(1);
        expect(await pending(email)).toBeNull();

        // A later sign-in for the address gets the same account, not a second one.
        const later = await issue(email);
        expect(await redeemEmailSignInByCode(email, later.code)).toEqual({ ok: true, user: account });
        expect(await accounts(email)).toHaveLength(1);
    });

    it("forty wrong codes at the same moment get five tries between them - after that the right code is refused too, and nobody is signed in", async () => {
        const email = db.address("forty-guesses");
        const { code } = await issue(email);

        const answers = await atOnce(40, () => redeemEmailSignInByCode(email, wrong(code)));

        expect(answers.some((answer) => answer.ok)).toBe(false);
        expect(await pending(email)).toMatchObject({ attempts: MAX_ATTEMPTS_PER_CODE, windowAttempts: MAX_ATTEMPTS_PER_CODE });
        expect(await redeemEmailSignInByCode(email, code)).toEqual(LOCKED);
        expect(await accounts(email)).toEqual([]);
    });

    it("the tries of the hour are counted across re-sent codes: fifteen, then no new code and no sign-in - until the hour has passed", async () => {
        const email = db.address("hour");
        const codesOfTheHour = MAX_ATTEMPTS_PER_WINDOW / MAX_ATTEMPTS_PER_CODE;
        let last = await issue(email);
        for (let sent = 1; ; sent++) {
            // Twelve wrong guesses at once: five of them are counted against the code.
            await atOnce(12, () => redeemEmailSignInByCode(email, wrong(last.code)));
            if (sent === codesOfTheHour) break;
            last = await issue(email);      // a new email does not start a new hour
        }

        expect((await pending(email))!.windowAttempts).toBe(MAX_ATTEMPTS_PER_WINDOW);
        expect(await issueEmailSignIn(email)).toMatchObject({ ok: false, reason: "locked" });
        expect(await redeemEmailSignInByCode(email, last.code)).toEqual(LOCKED);
        expect(await accounts(email)).toEqual([]);

        // The hour has passed (its start is moved into the past): a new code, and it signs in.
        await db.raw.emailSignIn.update({ where: { emailNormalized: email }, data: { windowStartedAt: new Date(Date.now() - ATTEMPT_WINDOW_MS - 1000) } });
        const fresh = await issue(email);
        expect((await pending(email))!.windowAttempts).toBe(0);
        expect((await redeemEmailSignInByCode(email, fresh.code)).ok).toBe(true);
    });

    it("a new email replaces the one before it: the old code and the old link are dead, the new code signs in", async () => {
        const email = db.address("replaced");
        const first = await issue(email);
        let second = await issue(email);
        while (second.code === first.code) second = await issue(email);      // one chance in a million

        expect(await redeemEmailSignInByToken(first.token)).toEqual(INVALID);
        expect(await redeemEmailSignInByCode(email, first.code)).toEqual(INVALID);
        expect(await accounts(email)).toEqual([]);

        expect((await redeemEmailSignInByCode(email, second.code)).ok).toBe(true);
        expect(await accounts(email)).toHaveLength(1);
    });

    it("past its ten minutes neither the code nor the link signs in", async () => {
        const email = db.address("expired");
        const { code, token } = await issue(email);
        await db.raw.emailSignIn.update({ where: { emailNormalized: email }, data: { expiresAt: new Date(Date.now() - 1000) } });

        expect(await redeemEmailSignInByCode(email, code)).toEqual(EXPIRED);
        expect(await redeemEmailSignInByToken(token)).toEqual(EXPIRED);
        expect(await accounts(email)).toEqual([]);
    });

    it("`_` and `%` in an address stand for themselves: neither the email nor the sign-in reaches the account of a similar address", async () => {
        const other = db.address("simXlar");
        await db.raw.user.create({ data: { email: other, emailNormalized: other, emailVerified: new Date() } });

        for (const label of ["sim_lar", "sim%lar"]) {
            const email = db.address(label);
            const issued = await issue(email);
            expect(issued.email).toBe(email);

            const redeemed = await redeemEmailSignInByCode(email, issued.code);
            expect(redeemed).toMatchObject({ ok: true, user: { email } });
        }
        expect(await accounts(other)).toHaveLength(1);
    });

    it("an account from before normalization is found by its address in any letter case, also with `_` in it", async () => {
        const old = db.address("Old_Row");
        const { id } = await db.raw.user.create({ data: { email: old }, select: { id: true } });

        const issued = await issue(old.toLowerCase());
        expect(issued.email).toBe(old);
        expect(await redeemEmailSignInByCode(old.toLowerCase(), issued.code)).toEqual({ ok: true, user: { id, email: old } });
    });

    it("another sign-in is creating the account of a new address at the very moment its code is redeemed: the code signs in to that account, and there is no second one", async () => {
        const email = db.address("two-sign-ins");
        const { code } = await issue(email);
        let other!: { id: string; email: string };
        let redemption!: Promise<RedeemResult>;

        await db.inTransaction(async (otherSignIn) => {
            // Another sign-in for the same mailbox (through Google, say) has
            // inserted the account and has not committed yet ...
            other = await otherSignIn.user.create({ data: { email, emailNormalized: email, emailVerified: new Date() }, select: { id: true, email: true } });
            // ... when the code is redeemed: it finds no account, inserts one
            // itself, and the database makes that insert wait for the first.
            redemption = redeemEmailSignInByCode(email, code);
            expect(await eventually(async () => (await waitingForALock(otherSignIn)) === 1)).toBe(true);
        });

        expect(await redemption).toEqual({ ok: true, user: other });
        expect(await accounts(email)).toEqual([other]);
        expect(await pending(email)).toBeNull();
    });
});
