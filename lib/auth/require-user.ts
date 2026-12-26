import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";

/**
 * Where a request goes when it carries a session cookie the server did not
 * accept. The route there tells the reasons apart: a session that has ended
 * loses its cookie and goes to /login; one that could not be checked
 * because the database did not answer gets a 503 and keeps its cookie —
 * see `app/session-expired/route.ts`.
 *
 * Redirecting such a request straight to /login would loop: the middleware
 * only decodes the cookie, sees a token, and bounces "signed-in" visitors
 * away from /login again.
 */
export const SESSION_EXPIRED_PATH = "/session-expired";

/**
 * The signed-in user's id, or `null`. The one place that calls
 * `getServerSession`: API routes ask here, pages through `requireUserId()`.
 *
 * Every call runs the `session` callback of `lib/auth.ts`, which asks the
 * session registry. The answer is not remembered.
 *
 * `null` means that nobody may be let in, NOT that the session has ended.
 * NextAuth answers it when there is no session cookie, when the cookie does
 * not decode, and for whatever its callbacks throw - an ended session is
 * such a throw. It answers the same when the registry could not be asked:
 * the `session` callback then returns an empty session. A caller that has
 * to tell these apart asks `readSessionState()` (`lib/auth/session-state.ts`).
 *
 * What `getServerSession` itself throws, such as for a configuration that
 * NextAuth refuses, is a fault and not "nobody": it is not caught here.
 */
export async function getSessionUserId(): Promise<string | null> {
    const session = await getServerSession(authOptions);
    return session?.user?.id || null;
}

/**
 * The signed-in user's id, for server components under `app/(app)`.
 *
 * The `(app)` layout guards the first render, but layouts are not
 * re-rendered on client-side navigation, so a page can run on its own with
 * a session that was revoked in the meantime. EVERY page under `app/(app)`
 * therefore calls this helper itself, including the ones that need no id
 * (`__tests__/integration/app-pages-session-guard.test.ts` keeps it so).
 */
export async function requireUserId(): Promise<string> {
    const userId = await getSessionUserId();
    if (!userId) redirect(SESSION_EXPIRED_PATH);
    return userId;
}
