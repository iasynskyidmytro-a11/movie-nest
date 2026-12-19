/**
 * Verifies, against a REAL database, what a Google sign-in writes - and that
 * it works without storing any Google token.
 *
 * It calls exactly what NextAuth calls, in the same order:
 *
 *   new user:       signIn callback -> adapter.createUser -> adapter.linkAccount
 *                   -> adapter.getUserByAccount
 *   returning user: signIn callback finds the Google id (`sub`) and lets it in
 *   existing user:  signIn callback links the Google account to that row
 *
 * The Google account object passed in carries the tokens Google really sends
 * (access token, ID token, ...), to show they are dropped rather than stored
 * or rejected. A real Google round trip in a browser is NOT part of this -
 * that needs a person.
 *
 * Works only on throwaway `@example.invalid` addresses with a random tag
 * (as a Workspace domain, so Google counts as the authority for them) and
 * deletes every row it created.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/verify-google-link.ts
 */
import { randomBytes } from "crypto";
import { loadEnvConfig } from "@next/env";
import type { AdapterAccount, AdapterUser } from "next-auth/adapters";

// The app's modules read their settings at import time (lib/env.ts), so the
// environment is loaded first - the same files Next itself reads - and the
// app modules are imported inside main().
loadEnvConfig(process.cwd(), false, { info() {}, error: console.error });

const TAG = `verify-${randomBytes(4).toString("hex")}`;
const DOMAIN = "example.invalid";
const addr = (name: string) => `${TAG}.${name}@${DOMAIN}`;
const LINK_COLUMNS = "id,provider,providerAccountId,type,userId";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
    if (!ok) failures++;
}

// What Google hands back with the account on a sign-in.
const GOOGLE_TOKENS = {
    access_token: "ya29.not-a-real-access-token",
    id_token:     "eyJhbGciOi.not-a-real.id-token",
    expires_at:   Math.floor(Date.now() / 1000) + 3600,
    token_type:   "Bearer",
    scope:        "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile",
};
const googleAccount = (sub: string) => ({ type: "oauth" as const, provider: "google", providerAccountId: sub, ...GOOGLE_TOKENS });
const googleProfile = (email: string) => ({ email, email_verified: true, hd: DOMAIN });

async function main() {
    const { prisma } = await import("@/lib/prisma");
    const { authOptions } = await import("@/lib/auth");
    const { normalizeEmail } = await import("@/lib/utils");

    const adapter = authOptions.adapter!;
    // NextAuth takes the types of these two from a package that is not
    // installed (`@auth/core`), so without a type here they are `any`.
    const createUser = adapter.createUser as (user: Omit<AdapterUser, "id">) => Promise<AdapterUser>;
    const linkAccount = adapter.linkAccount as (account: AdapterAccount) => Promise<void>;
    const signIn = authOptions.callbacks!.signIn!;
    const findLink = (sub: string) =>
        prisma.account.findUnique({ where: { provider_providerAccountId: { provider: "google", providerAccountId: sub } } });
    const cleanup = () => prisma.user.deleteMany({ where: { email: { startsWith: `${TAG}.` } } });

    try {
        const columns = (await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
            `select column_name from information_schema.columns where table_name = 'Account' order by ordinal_position`,
        )).map((r) => r.column_name);
        check("the Account table has no token columns", !columns.some((c) => /token|scope|expires_at|session_state/.test(c)), columns.join(", "));

        // 1 ── a brand-new Google user ──────────────────────────────────────
        {
            const email = addr("new");
            const sub = `${TAG}-sub-new`;
            const allowed = await signIn({ user: { id: sub, email }, account: googleAccount(sub), profile: googleProfile(email) });
            check("new user: the signIn callback lets them through", allowed === true, String(allowed));

            const user = await createUser({ email, name: "Verify", image: null, emailVerified: null });
            await linkAccount({ ...googleAccount(sub), userId: user.id });
            const link = await findLink(sub);
            check("…the Google account is linked to the new user", link?.userId === user.id && link?.type === "oauth");
            check("…the Google id (sub) is stored exactly as given", link?.providerAccountId === sub);
            check("…and the link holds nothing else", !!link && Object.keys(link).sort().join(",") === LINK_COLUMNS, link ? Object.keys(link).sort().join(",") : "no row");

            const found = await adapter.getUserByAccount!({ provider: "google", providerAccountId: sub });
            check("…the user is found again by the Google id", found?.id === user.id);

            // 2 ── the same person comes back ───────────────────────────────
            const again = await signIn({ user: { id: user.id, email }, account: googleAccount(sub), profile: googleProfile(email) });
            check("returning user (known sub): signs in at once", again === true, String(again));
            check("…and no second link was created", (await prisma.account.count({ where: { userId: user.id } })) === 1);
        }

        // 3 ── an account that exists but has no Google link yet ────────────
        {
            const email = addr("existing");
            const sub = `${TAG}-sub-existing`;
            const before = await prisma.user.create({
                data: { email, emailNormalized: normalizeEmail(email), emailVerified: new Date(), nickname: "kept", region: "PL" },
            });
            const userArg: { id: string; email: string } = { id: sub, email };
            const allowed = await signIn({ user: userArg, account: googleAccount(sub), profile: googleProfile(email) });
            const link = await findLink(sub);
            check("existing account: Google is linked to that same row", allowed === true && link?.userId === before.id);
            check("…the session is issued for the existing id", userArg.id === before.id);
            check("…and the link holds nothing but the link", !!link && Object.keys(link).sort().join(",") === LINK_COLUMNS);
            const after = await prisma.user.findUnique({ where: { id: before.id } });
            check("…the user row itself is unchanged", after?.nickname === "kept" && after?.region === "PL" && after?.email === email
                && after?.createdAt.getTime() === before.createdAt.getTime() && after?.emailVerified?.getTime() === before.emailVerified?.getTime());
            check("…no duplicate account for the address", (await prisma.user.count({ where: { email } })) === 1);
        }

        // ── cleanup ────────────────────────────────────────────────────────
        const users = await cleanup();
        const linksLeft = await prisma.account.count({ where: { providerAccountId: { startsWith: `${TAG}-` } } });
        console.log(`cleanup: removed ${users.count} throwaway accounts, links left behind: ${linksLeft}`);
        check("cleanup left nothing behind", users.count === 2 && linksLeft === 0);
    } catch (err) {
        console.error("FATAL", err);
        failures++;
        await cleanup().catch(() => {});
    } finally {
        await prisma.$disconnect();
    }

    console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
    console.error("FATAL", err);
    process.exit(1);
});
