/**
 * Verifies the passwordless sign-in guarantees against a REAL database —
 * the properties that mocked unit tests cannot show, because they depend on
 * how Postgres serializes concurrent writes:
 *
 *   - a code / link is redeemed exactly once under parallel requests
 *   - at most MAX_ATTEMPTS_PER_CODE tries per code under parallel requests
 *   - the code and the link invalidate each other
 *   - re-sending does not reset the guess budget (window lock)
 *   - expiry, replacement by a newer code
 *   - existing accounts are reused, never duplicated
 *
 * Sends no email. Works only on throwaway `@example.invalid` addresses with
 * a random tag and deletes every row it created.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/verify-email-signin.ts
 */
process.env.NEXTAUTH_SECRET ??= "verify-email-signin-script-secret";

import "dotenv/config";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { buildGooglePendingToken, linkPendingGoogleAccount } from "@/lib/auth/google-pending";

const TAG = `verify-${randomBytes(4).toString("hex")}`;
const addr = (name: string) => `${TAG}.${name}@example.invalid`;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
    if (!ok) failures++;
}

const wrongCode = (right: string) => (right === "000000" ? "111111" : "000000");

async function main() {
    // Loaded here and not at the top: it reads the settings at import time
    // (lib/env.ts), and the secret above is set only after the imports.
    const {
        issueEmailSignIn,
        redeemEmailSignInByCode,
        redeemEmailSignInByToken,
        MAX_ATTEMPTS_PER_CODE,
        MAX_ATTEMPTS_PER_WINDOW,
    } = await import("@/lib/auth/email-signin");

    async function issue(email: string) {
        const issued = await issueEmailSignIn(email);
        if (!issued.ok) throw new Error(`could not issue for ${email}: ${issued.reason}`);
        return issued;
    }

    // 1 ── one winner among parallel correct codes ─────────────────────────────
    {
        const email = addr("parallel-code");
        const { code } = await issue(email);
        // Stay under the per-code try limit so every request gets to compare.
        const results = await Promise.all(
            Array.from({ length: MAX_ATTEMPTS_PER_CODE }, () => redeemEmailSignInByCode(email, code)),
        );
        const wins = results.filter(r => r.ok).length;
        const users = await prisma.user.count({ where: { email } });
        const rows = await prisma.emailSignIn.count({ where: { email } });
        check("parallel correct codes: exactly one signs in", wins === 1, `${wins} of ${results.length}`);
        check("…and exactly one account was created", users === 1, `${users}`);
        check("…and the pending row is gone", rows === 0);
    }

    // 2 ── one winner among parallel link redemptions ─────────────────────────
    {
        const email = addr("parallel-link");
        const { token } = await issue(email);
        const results = await Promise.all(Array.from({ length: 20 }, () => redeemEmailSignInByToken(token)));
        const wins = results.filter(r => r.ok).length;
        check("parallel link redemptions: exactly one signs in", wins === 1, `${wins} of ${results.length}`);
    }

    // 3 ── the two ways in invalidate each other ───────────────────────────────
    {
        const email = addr("link-then-code");
        const { code, token } = await issue(email);
        const viaLink = await redeemEmailSignInByToken(token);
        const viaCode = await redeemEmailSignInByCode(email, code);
        check("link used → the code from the same email is dead", viaLink.ok && !viaCode.ok);
    }
    {
        const email = addr("code-then-link");
        const { code, token } = await issue(email);
        const viaCode = await redeemEmailSignInByCode(email, code);
        const viaLink = await redeemEmailSignInByToken(token);
        check("code used → the link from the same email is dead", viaCode.ok && !viaLink.ok);
    }

    // 4 ── try limit holds under a parallel burst of wrong codes ──────────────
    {
        const email = addr("burst");
        const { code, token } = await issue(email);
        await Promise.all(Array.from({ length: 40 }, () => redeemEmailSignInByCode(email, wrongCode(code))));
        const row = await prisma.emailSignIn.findFirst({ where: { email } });
        check(
            `40 parallel wrong codes: only ${MAX_ATTEMPTS_PER_CODE} tries were ever charged`,
            row?.attempts === MAX_ATTEMPTS_PER_CODE,
            `attempts=${row?.attempts}`,
        );
        const late = await redeemEmailSignInByCode(email, code);
        check("…after that even the right code is refused", !late.ok && late.reason === "locked", late.ok ? "ok" : late.reason);
        const users = await prisma.user.count({ where: { email } });
        check("…and nobody was signed in or created", users === 0);
        const viaLink = await redeemEmailSignInByToken(token);
        check("…while the unguessable link from that email still works", viaLink.ok);
    }

    // 5 ── re-sending does not buy new guesses ────────────────────────────────
    {
        const email = addr("resend");
        let last = await issue(email);
        let rounds = 0;
        for (;;) {
            for (let i = 0; i < MAX_ATTEMPTS_PER_CODE; i++) {
                await redeemEmailSignInByCode(email, wrongCode(last.code));
            }
            rounds++;
            const next = await issueEmailSignIn(email);
            if (!next.ok) break;
            last = next;
            if (rounds > 10) break;
        }
        const row = await prisma.emailSignIn.findFirst({ where: { email } });
        check(
            `wrong guesses are capped at ${MAX_ATTEMPTS_PER_WINDOW} across re-sent codes`,
            row?.windowAttempts === MAX_ATTEMPTS_PER_WINDOW,
            `windowAttempts=${row?.windowAttempts} after ${rounds} codes`,
        );
        const again = await issueEmailSignIn(email);
        check("…and no new code is issued while locked", !again.ok);
        const late = await redeemEmailSignInByCode(email, last.code);
        check("…and the last right code is refused", !late.ok && late.reason === "locked", late.ok ? "ok" : late.reason);
    }

    // 6 ── expiry ─────────────────────────────────────────────────────────────
    {
        const email = addr("expired");
        const { code, token } = await issue(email);
        await prisma.emailSignIn.updateMany({ where: { email }, data: { expiresAt: new Date(Date.now() - 1000) } });
        const viaCode = await redeemEmailSignInByCode(email, code);
        const viaLink = await redeemEmailSignInByToken(token);
        check("expired code is refused", !viaCode.ok && viaCode.reason === "expired", viaCode.ok ? "ok" : viaCode.reason);
        check("expired link is refused", !viaLink.ok && viaLink.reason === "expired", viaLink.ok ? "ok" : viaLink.reason);
    }

    // 7 ── a newer email replaces the older one ───────────────────────────────
    {
        const email = addr("replaced");
        const first = await issue(email);
        const second = await issue(email);
        const oldLink = await redeemEmailSignInByToken(first.token);
        const oldCode = first.code === second.code
            ? { ok: false as const }                       // 1-in-a-million collision: nothing to assert
            : await redeemEmailSignInByCode(email, first.code);
        const newCode = await redeemEmailSignInByCode(email, second.code);
        check("older link is dead once a new email was requested", !oldLink.ok);
        check("older code is dead once a new email was requested", !oldCode.ok);
        check("the newest code works", newCode.ok);
    }

    // 8 ── existing accounts: reused, data kept, no duplicates ────────────────
    {
        const email = addr("existing");
        const before = await prisma.user.create({
            data: { email, emailNormalized: email, emailVerified: new Date(), nickname: "kept", region: "PL" },
        });
        const { code } = await issue(email.toUpperCase());       // typed in another case
        const result = await redeemEmailSignInByCode(email, code);
        const after = await prisma.user.findMany({ where: { email } });
        check("existing account: signs in as the same user", result.ok && result.user.id === before.id);
        check("…no duplicate account", after.length === 1, `${after.length}`);
        check("…its data is untouched", after[0]?.nickname === "kept" && after[0]?.region === "PL" && after[0]?.createdAt.getTime() === before.createdAt.getTime());
    }
    {
        const email = addr("unconfirmed");
        const before = await prisma.user.create({
            data: { email, emailNormalized: email, emailVerified: null, nickname: "kept" },
        });
        const { token } = await issue(email);
        const result = await redeemEmailSignInByToken(token);
        const after = await prisma.user.findUnique({ where: { id: before.id } });
        check("account whose address was never confirmed: the mailbox owner gets the same account", result.ok && result.user.id === before.id);
        check("…the email is marked proven, nothing else on the row changes", after?.emailVerified !== null && after?.nickname === "kept");
    }

    // 9 ── Google account waiting for the mailbox to be confirmed ─────────────
    {
        const email = addr("google-external");
        const sub = `verify-sub-${TAG}`;
        const pending = buildGooglePendingToken(sub, email);

        // Somebody else proves a DIFFERENT mailbox while holding that token.
        const other = addr("google-other");
        const otherIssued = await issue(other);
        const otherResult = await redeemEmailSignInByCode(other, otherIssued.code);
        const wrongMailbox = otherResult.ok ? await linkPendingGoogleAccount(otherResult.user, pending) : "error";
        check("pending Google sign-in is NOT linked to a different mailbox", wrongMailbox === "ignored", wrongMailbox);

        // The right mailbox is proven: account created, Google linked.
        const { code } = await issue(email);
        const result = await redeemEmailSignInByCode(email, code);
        const outcome = result.ok ? await linkPendingGoogleAccount(result.user, pending) : "error";
        const linked = await prisma.account.findUnique({
            where: { provider_providerAccountId: { provider: "google", providerAccountId: sub } },
        });
        check("external Google address: account exists only after the code, Google then linked",
            outcome === "linked" && result.ok && linked?.userId === result.user.id, outcome);

        // Presenting it again changes nothing; another user cannot take the sub.
        const again = result.ok ? await linkPendingGoogleAccount(result.user, pending) : "error";
        const thief = otherResult.ok
            ? await linkPendingGoogleAccount({ id: otherResult.user.id, email }, pending)
            : "error";
        const accounts = await prisma.account.count({ where: { provider: "google", providerAccountId: sub } });
        check("…linking twice makes no duplicate, and the Google account stays with one user",
            again === "already_linked" && thief === "ignored" && accounts === 1, `${again}/${thief}/${accounts}`);
    }

    // 10 ── nothing usable is stored ──────────────────────────────────────────
    {
        const email = addr("storage");
        const { code, token } = await issue(email);
        const row = await prisma.emailSignIn.findFirst({ where: { email } });
        const stored = JSON.stringify(row);
        check("the stored row contains neither the code nor the link token", !stored.includes(token) && !stored.includes(`"${code}"`));
    }
}

async function cleanup() {
    const rows = await prisma.emailSignIn.deleteMany({ where: { email: { startsWith: TAG } } });
    const users = await prisma.user.deleteMany({ where: { email: { startsWith: TAG } } });
    console.log(`cleanup: removed ${rows.count} pending rows, ${users.count} throwaway accounts`);
}

main()
    .catch((err: unknown) => { console.error("ERROR", err); failures++; })
    .then(cleanup)
    .catch((err: unknown) => { console.error("CLEANUP ERROR", err); failures++; })
    .finally(async () => {
        await prisma.$disconnect();
        console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
        process.exit(failures === 0 ? 0 : 1);
    });
