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
 * The signed-in user's id, for server components under `app/(app)`.
 *
 * The `(app)` layout guards the first render, but layouts are not
 * re-rendered on client-side navigation, so a page can run on its own with
 * a session that was revoked in the meantime. EVERY page under `app/(app)`
 * therefore calls this helper itself, including the ones that need no id
 * (`__tests__/integration/app-pages-session-guard.test.ts` keeps it so).
 */
export async function requireUserId(): Promise<string> {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) redirect(SESSION_EXPIRED_PATH);
    return session.user.id;
}
