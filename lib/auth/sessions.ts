import { prisma } from "@/lib/prisma";
import { deviceLabel } from "@/lib/auth/device-label";

/**
 * The registry of browser sessions: one `UserSession` row per sign-in.
 * Nothing from the sign-in library is imported here on purpose: whatever
 * signs a person in asks this module to create, check and end rows.
 * `lib/auth.ts` creates a row at sign-in and checks it on every read of the
 * session; the routes under `app/api/account/sessions` list and end rows.
 *
 * Rules:
 *
 *  - A session ends for good 30 days after sign-in; activity never moves
 *    that moment (`expiresAt` is written once, at creation).
 *  - A session ends after 14 days without activity.
 *  - Ending a session deletes its row. No row = no access.
 *  - Kept apart: real activity (any request that checked the session), its
 *    write (at most once per ACTIVITY_WRITE_INTERVAL_MS per session) and
 *    validity (decided on every check from the stored row, never from a
 *    remembered answer). The stored time may lag by up to the write
 *    interval, so a session can end up to five minutes EARLIER than 14 days
 *    after the last request. Never later.
 *  - All times come from the app's clock (`now`), never the database's.
 *
 * When the database does not answer:
 *
 *  - Every call gets SESSION_STORE_TIMEOUT_MS: a database that accepts the
 *    connection and then stays silent would otherwise hold the request
 *    forever.
 *  - `checkSession` answers "unavailable": access must be refused, but the
 *    session has not ended. Everything else throws
 *    `SessionStoreUnavailableError`: nothing may be reported as done.
 *  - A timeout does not cancel the statement; a database that comes back
 *    may still run it, so every write is harmless when late: a late DELETE
 *    ends what was asked to be ended; a late activity UPDATE cannot bring a
 *    deleted row back, refresh an expired one or write `expiresAt`. The one
 *    leftover: a late `createSession` leaves a row no token points at -
 *    unusable, shown in the person's list until they end it or 14 days pass.
 */

export const SESSION_ABSOLUTE_MS        = 30 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS            = 14 * 24 * 60 * 60 * 1000;
export const ACTIVITY_WRITE_INTERVAL_MS = 5 * 60 * 1000;
export const SESSION_STORE_TIMEOUT_MS   = 3000;
export const CLEANUP_INTERVAL_MS        = 60 * 60 * 1000;
export const CLEANUP_RETRY_MS           = 5 * 60 * 1000;

export class SessionStoreUnavailableError extends Error {
    constructor(operation: string, cause: unknown) {
        super(`Session store unavailable: ${operation}`, { cause });
        this.name = "SessionStoreUnavailableError";
    }
}

export type SessionInvalidReason = "malformed" | "missing" | "wrong_user" | "expired" | "idle";

export type SessionCheck =
    | { status: "valid" }
    | { status: "invalid"; reason: SessionInvalidReason }
    | { status: "unavailable" };

export type ActiveSession = {
    id: string;
    os: string;
    browser: string;
    createdAt: Date;
    lastActiveAt: Date;
    current: boolean;
};

// ── time limit ───────────────────────────────────────────────────────────────

function withTimeout<T>(work: PromiseLike<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`no answer from the database in ${SESSION_STORE_TIMEOUT_MS} ms`)),
            SESSION_STORE_TIMEOUT_MS,
        );
        // Both handlers stay attached after the timer has fired, so a
        // statement that fails late is not an unhandled rejection.
        work.then(
            (value) => { clearTimeout(timer); resolve(value); },
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the rejection of the database call is passed on as it is
            (error) => { clearTimeout(timer); reject(error); },
        );
    });
}

/** Runs one registry call; any failure becomes `SessionStoreUnavailableError`. */
async function ask<T>(operation: string, work: () => PromiseLike<T>): Promise<T> {
    try {
        return await withTimeout(work());
    } catch (err) {
        throw new SessionStoreUnavailableError(operation, err);
    }
}

// Error class and code only: a database error message can carry an address.
function errorKind(err: unknown): string {
    const cause = err instanceof SessionStoreUnavailableError ? err.cause : err;
    if (!(cause instanceof Error)) return "unknown error";
    const code = (cause as { code?: unknown }).code;
    const text = typeof code === "string" ? `${cause.name} ${code}` : cause.name;
    return cause.message.startsWith("no answer from the database") ? `${text} (timed out)` : text;
}

// ── what "still good" means, in one place ────────────────────────────────────

const idleEdge = (now: Date) => new Date(now.getTime() - SESSION_IDLE_MS);

/** Rows that are still good at `now`. The check, the list and the count agree on this. */
const activeAt = (now: Date) => ({
    expiresAt:    { gt: now },
    lastActiveAt: { gte: idleEdge(now) },
});

/** The exact opposite of `activeAt`: what the cleanup may delete. */
const endedAt = (now: Date) => ({
    OR: [
        { expiresAt:    { lte: now } },
        { lastActiveAt: { lt: idleEdge(now) } },
    ],
});

// ── creating ─────────────────────────────────────────────────────────────────

/** One new session for one sign-in. Throws when it could not be stored. */
export async function createSession(
    userId: string,
    userAgent: string | null | undefined,
    now: Date = new Date(),
): Promise<{ id: string; expiresAt: Date }> {
    const { os, browser } = deviceLabel(userAgent);
    return ask("create", () =>
        prisma.userSession.create({
            data: {
                userId,
                os,
                browser,
                createdAt:    now,
                lastActiveAt: now,
                expiresAt:    new Date(now.getTime() + SESSION_ABSOLUTE_MS),
            },
            select: { id: true, expiresAt: true },
        }),
    );
}

// ── checking ─────────────────────────────────────────────────────────────────

/**
 * Is this session still good, and is it this user's? Never throws.
 *
 * Asks the database every time: an answer is never remembered, so a
 * revocation holds from the very next check.
 */
export async function checkSession(
    sessionId: unknown,
    userId: unknown,
    now: Date = new Date(),
): Promise<SessionCheck> {
    if (typeof sessionId !== "string" || !sessionId || typeof userId !== "string" || !userId) {
        return { status: "invalid", reason: "malformed" };
    }

    let row: { userId: string; expiresAt: Date; lastActiveAt: Date } | null;
    try {
        row = await ask("check", () =>
            prisma.userSession.findUnique({
                where:  { id: sessionId },
                select: { userId: true, expiresAt: true, lastActiveAt: true },
            }),
        );
    } catch (err) {
        console.error(`[sessions] could not check a session - access refused (${errorKind(err)})`);
        return { status: "unavailable" };
    }

    if (!row) return { status: "invalid", reason: "missing" };
    if (row.userId !== userId) return { status: "invalid", reason: "wrong_user" };

    const t = now.getTime();
    if (row.expiresAt.getTime() <= t) return { status: "invalid", reason: "expired" };
    if (t - row.lastActiveAt.getTime() > SESSION_IDLE_MS) return { status: "invalid", reason: "idle" };

    if (t - row.lastActiveAt.getTime() > ACTIVITY_WRITE_INTERVAL_MS) {
        await recordActivity(sessionId, userId, now);
    }
    return { status: "valid" };
}

/**
 * Moves `lastActiveAt` to `now` - if the row is still there, still good, and
 * was not already moved within the write interval. One UPDATE whose
 * conditions do all the work: of any number of simultaneous requests one
 * changes the row, and a late statement (see the header) is harmless.
 *
 * A failure does not refuse the request: the session was good a moment ago,
 * the stored time just stays old, and the next request tries again.
 */
async function recordActivity(sessionId: string, userId: string, now: Date): Promise<void> {
    try {
        await ask("record activity", () =>
            prisma.userSession.updateMany({
                where: {
                    id:           sessionId,
                    userId,
                    expiresAt:    { gt: now },
                    lastActiveAt: {
                        gte: idleEdge(now),
                        lt:  new Date(now.getTime() - ACTIVITY_WRITE_INTERVAL_MS),
                    },
                },
                data: { lastActiveAt: now },
            }),
        );
    } catch (err) {
        console.error(`[sessions] activity not recorded (${errorKind(err)})`);
    }
}

// ── ending ───────────────────────────────────────────────────────────────────

/**
 * Ends one session of this user. `true` = it existed and is gone now;
 * `false` = there was nothing to end (already over, or not this user's -
 * the two are deliberately not told apart). Throws when the database could
 * not confirm either.
 */
export async function revokeSession(userId: string, sessionId: string): Promise<boolean> {
    const { count } = await ask("revoke", () =>
        prisma.userSession.deleteMany({ where: { id: sessionId, userId } }),
    );
    return count === 1;
}

/** Ends every session of this user. Returns how many there were. Throws like `revokeSession`. */
export async function revokeAllSessions(userId: string): Promise<number> {
    const { count } = await ask("revoke all", () =>
        prisma.userSession.deleteMany({ where: { userId } }),
    );
    return count;
}

// ── listing ──────────────────────────────────────────────────────────────────

/**
 * This user's sessions that are still good, most recently active first.
 * Rows that have ended but were not cleaned up yet are left out.
 */
export async function listActiveSessions(
    userId: string,
    currentSessionId: string | null = null,
    now: Date = new Date(),
): Promise<ActiveSession[]> {
    const rows = await ask("list", () =>
        prisma.userSession.findMany({
            where:   { userId, ...activeAt(now) },
            orderBy: [{ lastActiveAt: "desc" }, { createdAt: "desc" }],
            select:  { id: true, os: true, browser: true, createdAt: true, lastActiveAt: true },
        }),
    );
    return rows.map((row) => ({ ...row, current: row.id === currentSessionId }));
}

export async function countActiveSessions(userId: string, now: Date = new Date()): Promise<number> {
    return ask("count", () => prisma.userSession.count({ where: { userId, ...activeAt(now) } }));
}

// ── cleaning up ──────────────────────────────────────────────────────────────

/**
 * Deletes the rows of sessions that ended on their own (expired or idle),
 * for all users. Housekeeping only: `checkSession` and the list already
 * leave such rows out, whether or not this runs. It can never delete a row
 * `checkSession` would still accept - the two use opposite conditions.
 */
export async function cleanupExpiredSessions(now: Date = new Date()): Promise<number> {
    const { count } = await ask("cleanup", () => prisma.userSession.deleteMany({ where: endedAt(now) }));
    return count;
}

let nextCleanupAt = 0;
let cleanupInFlight: Promise<void> | null = null;

/**
 * `cleanupExpiredSessions`, at most once per CLEANUP_INTERVAL_MS per server
 * process, for callers on a hot path. Never throws. After a failed run the
 * next try comes in CLEANUP_RETRY_MS. The schedule lives in this process's
 * memory: a restart only means one cleanup sooner.
 */
export function cleanupExpiredSessionsIfDue(now: Date = new Date()): Promise<void> {
    if (cleanupInFlight) return cleanupInFlight;
    if (now.getTime() < nextCleanupAt) return Promise.resolve();

    cleanupInFlight = cleanupExpiredSessions(now)
        .then(() => {
            nextCleanupAt = now.getTime() + CLEANUP_INTERVAL_MS;
        })
        .catch((err) => {
            nextCleanupAt = now.getTime() + CLEANUP_RETRY_MS;
            console.error(`[sessions] cleanup of ended sessions failed (${errorKind(err)})`);
        })
        .finally(() => {
            cleanupInFlight = null;
        });
    return cleanupInFlight;
}

export function resetSessionCleanupForTests(): void {
    nextCleanupAt = 0;
    cleanupInFlight = null;
}
