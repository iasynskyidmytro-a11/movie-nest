import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

/**
 * What the Google sign-in guard in `lib/auth.ts` relies on inside NextAuth.
 * These read the installed library's source: if an upgrade changes any of
 * it, the guard has to be looked at again - and the stand checks with a
 * simulated Google repeated (`docs/agent-operations/TESTING_STRATEGY.md`).
 */
const ROOT = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

describe("NextAuth's OAuth callback - the behaviour the guard exists for", () => {
    const handler = read("node_modules/next-auth/core/lib/callback-handler.js");

    it("takes the user from the session cookie by decoding it - without asking anybody whether the session is still good", () => {
        const start = handler.indexOf("if (sessionToken)");
        const block = handler.slice(start, handler.indexOf('if (account.type === "email")'));

        expect(start).toBeGreaterThan(-1);
        expect(block).toMatch(/jwt\.decode\(/);
        expect(block).toMatch(/user = await getUser\(session\.sub\)/);
    });

    it("links an OAuth account it has not seen to that user", () => {
        const oauth = handler.slice(handler.indexOf('account.type === "oauth"'));

        expect(oauth).toMatch(/if \(user\) \{[\s\S]{0,120}await linkAccount\(\{\s*\.\.\.account,\s*userId: user\.id\s*\}\)/);
    });
});

describe("NextAuth's OAuth callback - what makes the guard work", () => {
    const route = read("node_modules/next-auth/core/routes/callback.js");
    const oauth = route.slice(route.indexOf('provider.type === "oauth"'), route.indexOf('provider.type === "email"'));

    it("a string returned by the signIn callback ends the request with a redirect - before the cookie is ever looked at", () => {
        const signIn       = oauth.indexOf("callbacks.signIn(");
        const stringReturn = oauth.indexOf('typeof isAllowed === "string"');
        const linkStep     = oauth.indexOf("_callbackHandler.default)(");

        expect(signIn).toBeGreaterThan(-1);
        expect(stringReturn).toBeGreaterThan(signIn);
        expect(linkStep).toBeGreaterThan(stringReturn);
        expect(oauth.slice(stringReturn, linkStep)).toMatch(/return \{\s*redirect: isAllowed,/);
    });

    it("the session cookie is created only after that step", () => {
        const linkStep = oauth.indexOf("_callbackHandler.default)(");
        const encode   = oauth.indexOf("jwt.encode(");

        expect(encode).toBeGreaterThan(linkStep);
    });
});

describe("the guard itself", () => {
    const auth = read("lib/auth.ts");
    const signIn = auth.slice(auth.indexOf("async signIn({ user, account, profile })"), auth.indexOf("async jwt({"));

    it("is the first statement of the signIn callback - nothing is read or written before it", () => {
        const code = signIn.replace(/\/\/.*$/gm, "");
        const guard = code.indexOf('if (account?.type === "oauth" && (await requestCarriesSessionCookie()))');

        expect(guard).toBeGreaterThan(-1);
        expect(code.slice(0, guard)).not.toMatch(/prisma\.|await /);
        expect(code.slice(guard, guard + 200)).toMatch(/return SESSION_COOKIE_FIRST_PATH;/);
    });

    it("covers every OAuth sign-in, not only the branch that needs an email in the profile", () => {
        const code = signIn.replace(/\/\/.*$/gm, "");

        expect(code.indexOf("requestCarriesSessionCookie()")).toBeLessThan(code.indexOf('account?.provider === "google" && user.email'));
    });

    it("sends the browser where a session cookie is dealt with", () => {
        expect(auth).toContain('const SESSION_COOKIE_FIRST_PATH = "/session-expired";');
        expect(read("lib/auth/require-user.ts")).toContain('export const SESSION_EXPIRED_PATH = "/session-expired";');
    });
});
