import type { AuthOptions } from "next-auth";
import type { Adapter, AdapterAccount, AdapterUser } from "next-auth/adapters";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { PrismaAdapter } from "@next-auth/prisma-adapter";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { errorKind } from "@/lib/error-kind";
import { normalizeEmail } from "@/lib/utils";
import { checkNickname } from "@/lib/nickname";
import { allow } from "@/lib/rate-limit";
import { ipLimitKey } from "@/lib/client-ip";
import { SessionRevokedError } from "@/lib/auth/session-revoked";
import { requestCarriesSessionCookie } from "@/lib/auth/session-cookie";
import {
    checkSession,
    cleanupExpiredSessionsIfDue,
    createSession,
    revokeSession,
    storeErrorKind,
} from "@/lib/auth/sessions";
import {
    redeemEmailSignInByCode,
    redeemEmailSignInByToken,
    type RedeemFailure,
} from "@/lib/auth/email-signin";
import { isGoogleAuthoritativeForEmail } from "@/lib/auth/google-authority";
import { buildGooglePendingToken, linkPendingGoogleAccount } from "@/lib/auth/google-pending";

// What the client's signIn("email-code") gets back in `error`.
const EMAIL_SIGNIN_ERRORS: Record<"code" | "link", Record<RedeemFailure, string>> = {
    code: { invalid: "EmailCodeInvalid", expired: "EmailCodeExpired", locked: "EmailCodeLocked" },
    link: { invalid: "EmailLinkInvalid", expired: "EmailLinkExpired", locked: "EmailLinkInvalid" },
};

/**
 * A refusal of the email sign-in that the form is meant to see. Its message
 * is one of a closed list of names (the two tables above, "RateLimit" and
 * "SignInUnavailable") - and those are the ONLY texts that may leave
 * `authorize`: NextAuth copies the message of whatever error `authorize`
 * throws into its answer to the browser
 * (`next-auth/core/routes/callback.js`), so a database error would send the
 * database's address out.
 */
class SignInRefusal extends Error {}

/**
 * The sign-in could not be checked: the limit's store or the database did
 * not answer, or something nobody planned for happened. Not "wrong code" -
 * the visitor reads a neutral "temporarily unavailable". Nobody is signed
 * in.
 */
const SIGN_IN_UNAVAILABLE = "SignInUnavailable";

// How OAuth names a refusal (RFC 6749, 4.1.2.1 and 5.2) and Google a wrong
// callback address: the only words of an error's text that are logged. They
// tell a wrong client secret from a sign-in the person cancelled.
const OAUTH_REFUSAL =
    /\b(?:access_denied|invalid_client|invalid_grant|invalid_request|invalid_scope|redirect_uri_mismatch|server_error|temporarily_unavailable|unauthorized_client|unsupported_grant_type|unsupported_response_type)\b/;

// The stock adapter inserts the user row on a first Google sign-in and knows
// nothing about `emailNormalized`. Fill it in the same insert: a row without
// it is invisible to the canonical lookups (email sign-in, the Google
// callback below), so a second account for the same mailbox could be created.
//
// `emailVerified` is set here too (NextAuth passes null for OAuth sign-ups):
// only Google sign-in reaches this insert, and the `signIn` callback below
// has already refused any Google profile whose email Google itself does not
// report as verified.
//
// `linkAccount` is replaced so Google's access and ID tokens are not kept:
// this app only signs people in and never calls a Google API on their
// behalf. A Google account is identified by its permanent id (`sub`, stored
// as `providerAccountId`).
const adapter: Adapter = {
    ...PrismaAdapter(prisma),
    createUser: (data: Omit<AdapterUser, "id">) =>
        prisma.user.create({
            data: {
                ...data,
                emailNormalized: normalizeEmail(data.email),
                emailVerified:   data.emailVerified ?? new Date(),
            },
        }),
    linkAccount: async (account: AdapterAccount) => {
        await prisma.account.create({ data: accountLink(account.userId, account) });
    },
};

/** The only columns an `Account` row has: who, which provider, which id there. */
function accountLink(
    userId: string,
    account: { type: string; provider: string; providerAccountId: string },
) {
    return {
        userId,
        type:              account.type,
        provider:          account.provider,
        providerAccountId: account.providerAccountId,
    };
}

// The callbacks are not handed the request. A sign-in always runs inside
// NextAuth's own route handler, where the request headers can be read; the
// header is used for the two device words of the new session and nothing
// else (`lib/auth/device-label.ts`).
async function requestUserAgent(): Promise<string | null> {
    try {
        return (await headers()).get("user-agent");
    } catch {
        return null;
    }
}

// Where a request with a session cookie the server has not accepted is dealt
// with (`app/session-expired/route.ts`). The same address as
// `SESSION_EXPIRED_PATH` in `lib/auth/require-user.ts`; not imported from
// there because that module imports this one.
const SESSION_COOKIE_FIRST_PATH = "/session-expired";

export const authOptions: AuthOptions = {
    adapter,

    session: {
        strategy: "jwt",
        maxAge: 30 * 24 * 60 * 60,
    },

    providers: [
        // Passwordless sign-in: redeems the 6-digit code or the link token
        // from the sign-in email (`lib/auth/email-signin.ts`). Called with
        // either `{ email, code }` or `{ token }`. A Credentials provider's
        // `authorize` only runs on a POST to NextAuth's callback endpoint,
        // so opening the emailed link (a GET) can never create a session.
        CredentialsProvider({
            id: "email-code",
            name: "Email code",
            credentials: {
                email: { label: "Email", type: "text" },
                code:  { label: "Code", type: "text" },
                token: { label: "Token", type: "text" },
                // Optional: a Google sign-in waiting for this mailbox to be
                // proven — see lib/auth/google-pending.ts.
                googleLink: { label: "Pending Google sign-in", type: "text" },
            },
            async authorize(credentials, req) {
                try {
                    // The caller's network address comes from the one
                    // place that works it out (`lib/client-ip.ts`). Both
                    // can throw - no trustworthy address, or a limit that
                    // cannot be checked - and both are caught below: no
                    // sign-in without the check.
                    const perIp = ipLimitKey("email-signin:redeem:ip", req?.headers ?? {});
                    if (!(await allow(perIp, 20, 15 * 60 * 1000))) {
                        throw new SignInRefusal("RateLimit");
                    }

                    const viaLink = Boolean(credentials?.token);
                    const result = viaLink
                        ? await redeemEmailSignInByToken(credentials!.token)
                        : await redeemEmailSignInByCode(credentials?.email ?? "", credentials?.code ?? "");

                    if (!result.ok) {
                        // The message becomes `error` on the client's signIn() result.
                        throw new SignInRefusal(EMAIL_SIGNIN_ERRORS[viaLink ? "link" : "code"][result.reason]);
                    }

                    // The mailbox is proven. If this browser came here from a
                    // Google sign-in that was waiting for exactly that proof,
                    // link the Google account now. Best effort: it never fails
                    // the sign-in.
                    await linkPendingGoogleAccount(result.user, credentials?.googleLink);

                    return { id: result.user.id, email: result.user.email };
                } catch (err) {
                    if (err instanceof SignInRefusal) throw err;
                    // Anything else must not reach NextAuth as it is: its
                    // message would be sent to the browser. One fixed name
                    // goes out; what happened is logged by class and code.
                    console.error(`[auth] email sign-in could not be checked (${errorKind(err)})`);
                    throw new SignInRefusal(SIGN_IN_UNAVAILABLE);
                }
            },
        }),

        GoogleProvider({
            clientId: process.env.GOOGLE_CLIENT_ID!,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
        }),
    ],

    pages: {
        signIn: "/login",
        error: "/login",
        // No built-in "Signout" page with its own form: a visitor who opens
        // /api/auth/signout is sent into the app, where the real Log out
        // is. (This only replaces the page. The POST action behind it is
        // guarded separately - lib/auth/sign-out-gate.ts.)
        signOut: "/nest",
    },

    callbacks: {
        async signIn({ user, account, profile }) {
            try {
                // A return from Google is not processed for a browser that still
                // carries a session cookie - any cookie NextAuth would read the
                // session token from, valid or not, whatever its exact name.
                //
                // Left alone, NextAuth takes the user named inside that cookie
                // (it only decodes it - the session registry is not asked) and
                // LINKS a Google account it has not seen before to that user,
                // then creates a fresh session. A revoked, expired or
                // pre-registry cookie could be turned back into access that way,
                // with a Google link nothing in the interface shows or removes.
                //
                // So: no cookie-based linking, ever (there is no "add a second
                // Google account while signed in"). The cookie is dealt with
                // first, by the route that tells its three cases apart: a valid
                // session goes into the app, an ended one loses its cookie and
                // lands on /login, one that cannot be checked gets a 503 and
                // keeps its cookie. A string returned here ends the OAuth
                // callback before NextAuth looks at the cookie: nothing is
                // linked, created or signed in.
                //
                // First statement on purpose - before anything below reads or
                // writes the database.
                if (account?.type === "oauth" && (await requestCarriesSessionCookie())) {
                    return SESSION_COOKIE_FIRST_PATH;
                }

                if (account?.provider === "google" && user.email) {
                    // Require Google to confirm the email is verified before any linking
                    if (!(profile as { email_verified?: boolean })?.email_verified) {
                        return false;
                    }

                    // A Google account we already know (matched on Google's
                    // permanent id, `sub`) signs straight in.
                    const existingAccount = await prisma.account.findUnique({
                        where: {
                            provider_providerAccountId: {
                                provider: account.provider,
                                providerAccountId: account.providerAccountId,
                            },
                        },
                    });
                    if (existingAccount) {
                        return true;
                    }

                    // A Google account we have not seen before. Its email claim
                    // is trusted on its own only when Google hosts that mailbox
                    // (Gmail, or a Workspace domain). For any other address
                    // `email_verified` may be stale — the mailbox can have
                    // changed hands — so neither a new account nor a join with
                    // an existing one happens on Google's word. The visitor
                    // first proves the address with the emailed code; the Google
                    // account is linked right after (`lib/auth/google-pending.ts`).
                    // No session and no user row are created by this redirect.
                    if (!isGoogleAuthoritativeForEmail(profile)) {
                        const params = new URLSearchParams({
                            email:      user.email as string,
                            googleLink: buildGooglePendingToken(account.providerAccountId, user.email as string),
                        });
                        return `/login?${params}`;
                    }

                    // From here Google hosts the mailbox, so signing in with this
                    // Google account proves the same thing the emailed code
                    // proves: control of the address. An account that already
                    // exists for the address is therefore joined, not duplicated,
                    // and no extra confirmation is asked for.
                    //
                    // Exact address first, then the canonical form: for Gmail the
                    // same mailbox can be spelled with dots / +tags, and an
                    // account registered under another spelling must still be
                    // recognised here instead of getting a twin.
                    const existingUser =
                        (await prisma.user.findUnique({
                            where:  { email: user.email as string },
                            select: { id: true, emailVerified: true },
                        })) ??
                        (await prisma.user.findUnique({
                            where:  { emailNormalized: normalizeEmail(user.email as string) },
                            select: { id: true, emailVerified: true },
                        }));
                    if (existingUser) {
                        // Link the Google account to the existing row - the row
                        // itself, its id and everything attached to it stay as
                        // they are. Only a still-empty `emailVerified` is filled
                        // in (Google has just vouched for the address).
                        await prisma.$transaction([
                            prisma.user.update({
                                where: { id: existingUser.id },
                                data:  { emailVerified: existingUser.emailVerified ?? new Date() },
                            }),
                            // Only the link itself - no Google tokens (see
                            // `linkAccount` above).
                            prisma.account.create({ data: accountLink(existingUser.id, account) }),
                        ]);
                        user.id = existingUser.id;
                    }
                }
                return true;
            } catch (err) {
                // NextAuth puts the message of whatever is thrown here into the
                // address it sends the browser to. One fixed name goes out
                // instead; nobody is signed in, and trying again is safe: the
                // link is stored in one transaction or not at all.
                console.error(`[auth] Google sign-in could not be checked (${errorKind(err)})`);
                return `/login?error=${SIGN_IN_UNAVAILABLE}`;
            }
        },

        async jwt({ token, user, trigger, session }) {
            if (user) {
                // Initial sign-in - the only time NextAuth passes `user`,
                // whichever way the person came in (code, link, Google).
                //
                // If the account cannot be read, or the session cannot be
                // stored, the sign-in fails: a token without a session row
                // is refused on the very next request (see `session`
                // below), so failing here is the honest outcome and the
                // person signs in again.
                const userId = user.id;
                const dbUser = await prisma.user.findUnique({
                    where:  { id: userId },
                    select: { nickname: true },
                });
                if (!dbUser) {
                    throw new Error('[auth.jwt] user not found while creating the session');
                }
                // One registry row per sign-in. Later refreshes of the token
                // never come through this branch, so they create nothing and
                // cannot move the 30-day end, which lives in the row.
                const created = await createSession(userId, await requestUserAgent());
                token.id       = userId;
                token.sid      = created.id;
                token.nickname = dbUser.nickname ?? null;
                return token;
            }

            // Client-triggered refresh via useSession().update({ nickname })
            // (components/nickname-form.tsx). Anybody signed in can send
            // anything here, so it passes the same rule as the saved
            // nickname; what does not pass leaves the token as it was.
            if (trigger === 'update') {
                const sent = checkNickname((session as { nickname?: unknown } | null | undefined)?.nickname);
                if (sent.ok) token.nickname = sent.nickname;
            }

            // No database here: the token only says who is asking and with
            // which session. Whether that session is still good is decided
            // in `session`, on every read; that also covers a deleted
            // account, whose sessions are deleted with it. An older token
            // may still carry a `pwd` field; it is not read.
            return token;
        },

        async session({ session, token }) {
            // Asked on every server-side read of the session - there is no
            // other way for the app to learn who is signed in - and never
            // answered from memory: a revoked session is refused from the
            // next request on.
            const check = await checkSession(token.sid, token.id);

            if (check.status === "unavailable") {
                // The registry could not be asked. Nobody is let in - an
                // empty answer is "no session" for `getServerSession` and
                // for the browser alike - but the session has not ended, so
                // nothing is thrown: a throw would make NextAuth delete the
                // cookie of a valid session. It works again as soon as the
                // database answers.
                return {} as typeof session;
            }
            if (check.status === "invalid") {
                // Over for good: revoked, expired, idle too long, the
                // account deleted, or a token from before the registry
                // (no `sid`). NextAuth turns the throw into "no session"
                // and deletes the cookie where it can.
                throw new SessionRevokedError(check.reason);
            }

            // Housekeeping, at most once an hour per server process. Not
            // awaited and never throws: it must not slow down or fail the
            // request that happened to trigger it.
            void cleanupExpiredSessionsIfDue();

            if (session.user && token.id) {
                session.user.id = token.id;
                session.user.nickname = token.nickname ?? null;
            }
            // The session id stays on the server: it is not copied here.
            return session;
        },
    },

    events: {
        // Cleanup only. NextAuth's sign-out action is reached solely for a
        // session that has already ended (lib/auth/sign-out-gate.ts stops
        // it for a valid one), so there is normally nothing left here - at
        // most the row of a session that expired and was not cleaned up
        // yet. It can never be the guarantee: NextAuth swallows whatever
        // this throws and clears the cookie regardless.
        async signOut({ token }) {
            if (token?.id && token.sid) await revokeSession(token.id, token.sid);
        },
    },

    logger: {
        error(code, metadata) {
            // A session being turned away is the mechanism working, not a
            // fault — keep it out of the error log.
            const err = metadata instanceof Error ? metadata : (metadata as { error?: unknown })?.error;
            if (code === 'JWT_SESSION_ERROR' && err instanceof SessionRevokedError) return;
            // Never the text: it can be the database's words, or the
            // caller's - NextAuth builds errors out of the query string.
            const refusal = err instanceof Error ? OAUTH_REFUSAL.exec(err.message)?.[0] : undefined;
            const kind = storeErrorKind(err);
            console.error(`[next-auth][error][${code}]`, refusal ? `${kind} ${refusal}` : kind);
        },
    },

    secret: process.env.NEXTAUTH_SECRET,
};
