import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Cross-user access: one signed-in user trying to read or change another
 * user's data by changing what the request says.
 *
 * Two users, Alice and Mallory. The mocked database answers the way the real
 * one would: a row comes back only when the query's owner filter names its
 * real owner. Every test signs in as Mallory and aims at Alice's data. What
 * must hold everywhere: the owner filter is the id from the SESSION, and no
 * user id supplied in the URL or the body is ever used.
 */

const ALICE = "user_alice";
const MALLORY = "user_mallory";

// Alice owns "The Matrix" (tmdb 603); Mallory owns nothing.
const ALICE_ROW = {
    id: "um_alice_603",
    userId: ALICE,
    inWatchList: true,
    inWishList: false,
    mediaItem: { id: "mi_603", tmdbId: 603, mediaType: "movie", title: "The Matrix" },
};

const { getServerSession, readSessionState, db } = vi.hoisted(() => ({
    getServerSession: vi.fn(),
    readSessionState: vi.fn(),
    db: {
        userSession:         { findMany: vi.fn(), deleteMany: vi.fn() },
        user:                { update: vi.fn() },
        userMedia:           { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
        userMovieCollection: { upsert: vi.fn(), deleteMany: vi.fn() },
        movieCollection:     { findUnique: vi.fn() },
        $transaction:        vi.fn(async (ops: unknown) => (Array.isArray(ops) ? Promise.all(ops) : ops)),
    },
}));

vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
// The session routes learn who is asking from this helper (it decodes the
// caller's own cookie); the registry module behind them is the real one,
// talking to the mocked database above.
vi.mock("@/lib/auth/session-state", () => ({ readSessionState }));
vi.mock("@/lib/request-security", () => ({
    isSameOrigin:      () => true,
    forbiddenResponse: () => new Response('{"error":"Forbidden"}', { status: 403 }),
}));
vi.mock("@/lib/rate-limit", () => ({
    allow:               vi.fn(async () => true),
    limitRefusal:        vi.fn(async () => null),
    RateLimitUnavailableError: class extends Error {},
    rateLimitedResponse: () => new Response(null, { status: 429 }),
}));
// The caller's network address is not what these tests are about.
vi.mock("@/lib/client-ip", () => ({
    ipLimitKey:    (scope: string) => ({ scope, id: "203.0.113.7" }),
    clientAddress: () => "203.0.113.7",
}));
vi.mock("@/lib/media-item-service", () => ({ fetchPeopleForMedia: vi.fn(async () => []) }));
vi.mock("@/lib/format-user-media", () => ({ formatUserMedia: (um: { id: string }) => ({ rowId: um.id }) }));

import * as movieById from "@/app/api/movies/[id]/route";
import { PATCH as watchlistPatch } from "@/app/api/movies/watchlist/route";
import { POST as moveBulk } from "@/app/api/movies/move/bulk/route";
import { POST as watchlistSync } from "@/app/api/movies/watchlist/sync/route";
import { PATCH as nicknamePatch } from "@/app/api/account/nickname/route";
import { PATCH as regionPatch } from "@/app/api/account/region/route";
import { PATCH as posterOverridePatch } from "@/app/api/collections/[id]/poster-override/route";
import * as sessionsRoute from "@/app/api/account/sessions/route";
import { DELETE as sessionDelete } from "@/app/api/account/sessions/[id]/route";

const signInAs = (id: string) => getServerSession.mockResolvedValue({ user: { id } });

function request(path: string, method: string, body?: unknown) {
    return new NextRequest(`http://localhost:3000${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
    vi.clearAllMocks();
    // The database: a library row is found only through its real owner.
    db.userMedia.findFirst.mockImplementation(async ({ where }: any) =>
        where?.userId === ALICE && where?.mediaItem?.tmdbId === 603 ? ALICE_ROW : null);
    db.userMedia.findMany.mockImplementation(async ({ where }: any) =>
        where?.userId === ALICE ? [{ id: ALICE_ROW.id, mediaItem: { tmdbId: 603, mediaType: "movie" } }] : []);
    db.userMedia.update.mockResolvedValue(ALICE_ROW);
    db.userMedia.updateMany.mockResolvedValue({ count: 0 });
    db.userMedia.delete.mockResolvedValue(ALICE_ROW);
    db.user.update.mockResolvedValue({});
    db.movieCollection.findUnique.mockResolvedValue({ posterPath: "/default.jpg", tmdbDeletedAt: null });
    db.userMovieCollection.upsert.mockResolvedValue({});
    db.userMovieCollection.deleteMany.mockResolvedValue({ count: 0 });
});

// ── a single library item: /api/movies/[id] ─────────────────────────────────

describe("another user's library item (/api/movies/[id])", () => {
    const ID = "tmdb-movie-603";

    it("control: the owner can read it", async () => {
        signInAs(ALICE);

        const res = await movieById.GET(request(`/api/movies/${ID}`, "GET"), params(ID));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ rowId: ALICE_ROW.id });
    });

    it("read: not found for anyone else, and the lookup is filtered by the session's user", async () => {
        signInAs(MALLORY);

        const res = await movieById.GET(request(`/api/movies/${ID}`, "GET"), params(ID));

        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "Not found" });
        expect(db.userMedia.findFirst.mock.calls[0][0].where.userId).toBe(MALLORY);
    });

    it("change: not found, nothing is updated", async () => {
        signInAs(MALLORY);

        const res = await movieById.PATCH(request(`/api/movies/${ID}`, "PATCH", { inWishList: true }), params(ID));

        expect(res.status).toBe(404);
        expect(db.userMedia.update).not.toHaveBeenCalled();
    });

    it("delete: not found, nothing is deleted", async () => {
        signInAs(MALLORY);

        const res = await movieById.DELETE(request(`/api/movies/${ID}`, "DELETE"), params(ID));

        expect(res.status).toBe(404);
        expect(db.userMedia.delete).not.toHaveBeenCalled();
    });

    it("naming the owner in the body or the URL changes nothing", async () => {
        signInAs(MALLORY);

        const res = await movieById.PATCH(
            request(`/api/movies/${ID}?userId=${ALICE}`, "PATCH", { inWishList: true, userId: ALICE, id: ALICE_ROW.id }),
            params(ID),
        );

        expect(res.status).toBe(404);
        expect(db.userMedia.findFirst.mock.calls[0][0].where.userId).toBe(MALLORY);
        expect(db.userMedia.update).not.toHaveBeenCalled();
    });

    it("the answer for someone else's item is the same as for an item nobody has (no hint that it exists)", async () => {
        signInAs(MALLORY);

        const theirs = await movieById.GET(request(`/api/movies/${ID}`, "GET"), params(ID));
        const nobodys = await movieById.GET(request("/api/movies/tmdb-movie-999999", "GET"), params("tmdb-movie-999999"));

        expect(theirs.status).toBe(nobodys.status);
        expect(await theirs.json()).toEqual(await nobodys.json());
    });

    it("control: the owner's change goes to the owner's own row", async () => {
        signInAs(ALICE);

        const res = await movieById.PATCH(request(`/api/movies/${ID}`, "PATCH", { inWishList: true }), params(ID));

        expect(res.status).toBe(200);
        expect(db.userMedia.update.mock.calls[0][0].where).toEqual({ id: ALICE_ROW.id });
    });
});

// ── bulk operations on the library ──────────────────────────────────────────

describe("another user's library in bulk operations", () => {
    it("mark watched / unwatched (/api/movies/watchlist): only the session user's rows are in the filter", async () => {
        signInAs(MALLORY);

        const res = await watchlistPatch(request("/api/movies/watchlist", "PATCH", { inWatchList: false, inWishList: false, userId: ALICE }));

        expect(res.status).toBe(200);
        expect(db.userMedia.updateMany).toHaveBeenCalledTimes(1);
        expect(db.userMedia.updateMany.mock.calls[0][0].where.userId).toBe(MALLORY);
    });

    it("move between lists (/api/movies/move/bulk): someone else's ids move nothing", async () => {
        signInAs(MALLORY);

        const res = await moveBulk(request("/api/movies/move/bulk", "POST", { fromWishList: false, ids: ["tmdb-movie-603"], userId: ALICE }));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ moved: 0 });
        expect(db.userMedia.findMany.mock.calls[0][0].where.userId).toBe(MALLORY);
        expect(db.userMedia.updateMany).not.toHaveBeenCalled();
    });

    it("sync watched flags (/api/movies/watchlist/sync): someone else's ids change nothing", async () => {
        signInAs(MALLORY);

        const res = await watchlistSync(request("/api/movies/watchlist/sync", "POST", {
            inWishList: false, add: ["tmdb-movie-603"], remove: [], userId: ALICE,
        }));

        expect(res.status).toBe(200);
        expect(db.userMedia.findMany.mock.calls[0][0].where.userId).toBe(MALLORY);
        // No row of Mallory's matched, so there is no id to update.
        for (const [args] of db.userMedia.updateMany.mock.calls) {
            expect(args.where.id.in).toEqual([]);
        }
    });

    it("control: the owner's own ids are found and moved", async () => {
        signInAs(ALICE);
        db.userMedia.updateMany.mockResolvedValue({ count: 1 });

        const res = await moveBulk(request("/api/movies/move/bulk", "POST", { fromWishList: false, ids: ["tmdb-movie-603"] }));

        expect(await res.json()).toEqual({ moved: 1 });
        expect(db.userMedia.updateMany.mock.calls[0][0].where.id).toEqual({ in: [ALICE_ROW.id] });
    });
});

// ── account settings ────────────────────────────────────────────────────────

describe("another user's settings", () => {
    it("nickname: the row updated is the session user's, whatever id the body names", async () => {
        signInAs(MALLORY);

        const res = await nicknamePatch(request(`/api/account/nickname?userId=${ALICE}`, "PATCH", { nickname: "Mallory", userId: ALICE, id: ALICE }));

        expect(res.status).toBe(200);
        expect(db.user.update).toHaveBeenCalledTimes(1);
        expect(db.user.update.mock.calls[0][0]).toEqual({ where: { id: MALLORY }, data: { nickname: "Mallory" } });
    });

    it("region: the row updated is the session user's, whatever id the body names", async () => {
        signInAs(MALLORY);

        const res = await regionPatch(request("/api/account/region", "PATCH", { region: "PL", userId: ALICE, id: ALICE }));

        expect(res.status).toBe(200);
        expect(db.user.update.mock.calls[0][0].where).toEqual({ id: MALLORY });
        expect(db.user.update.mock.calls[0][0].data).toEqual({ region: "PL" });
    });

    it("franchise poster choice: stored under the session user only", async () => {
        signInAs(MALLORY);

        const res = await posterOverridePatch(
            request("/api/collections/10/poster-override", "PATCH", { posterPath: "/abc123.jpg", userId: ALICE }),
            params("10"),
        );

        expect(res.status).toBe(200);
        const call = db.userMovieCollection.upsert.mock.calls[0][0];
        expect(call.where).toEqual({ userId_collectionId: { userId: MALLORY, collectionId: 10 } });
        expect(call.create.userId).toBe(MALLORY);
    });

    it("franchise poster reset: removes the session user's choice only", async () => {
        signInAs(MALLORY);

        const res = await posterOverridePatch(
            request("/api/collections/10/poster-override", "PATCH", { posterPath: null, userId: ALICE }),
            params("10"),
        );

        expect(res.status).toBe(200);
        expect(db.userMovieCollection.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: MALLORY, collectionId: 10 } });
    });
});

// ── another user's sessions ──────────────────────────────────────────────────

describe("another user's sessions (/api/account/sessions)", () => {
    // Alice is signed in on two browsers, Mallory on one.
    const SESSIONS = [
        { id: "sess_alice_laptop", userId: ALICE,   os: "Windows", browser: "Chrome",  createdAt: new Date("2026-11-20T10:00:00Z"), lastActiveAt: new Date("2026-11-26T10:00:00Z") },
        { id: "sess_alice_phone",  userId: ALICE,   os: "iOS",     browser: "Safari",  createdAt: new Date("2026-11-21T10:00:00Z"), lastActiveAt: new Date("2026-11-26T09:00:00Z") },
        { id: "sess_mallory",      userId: MALLORY, os: "Linux",   browser: "Firefox", createdAt: new Date("2026-11-22T10:00:00Z"), lastActiveAt: new Date("2026-11-26T11:00:00Z") },
    ];
    let rows: typeof SESSIONS;

    const asUser = (userId: string, sessionId: string) =>
        readSessionState.mockResolvedValue({ status: "valid", userId, sessionId });
    const del = (id: string, extra = "", body?: unknown) =>
        sessionDelete(
            new NextRequest(`http://localhost:3000/api/account/sessions/${id}${extra}`, {
                method:  "DELETE",
                headers: { "Content-Type": "application/json" },
                body:    body === undefined ? undefined : JSON.stringify(body),
            }),
            { params: Promise.resolve({ id }) },
        );

    beforeEach(() => {
        rows = SESSIONS.map((row) => ({ ...row }));
        // The mocked database answers the way the real one would: a row is
        // found or removed only when the owner in the filter is its owner.
        db.userSession.findMany.mockImplementation(async ({ where }: any) => rows.filter((r) => r.userId === where.userId));
        db.userSession.deleteMany.mockImplementation(async ({ where }: any) => {
            const before = rows.length;
            rows = rows.filter((r) => !(r.userId === where.userId && (where.id === undefined || r.id === where.id)));
            return { count: before - rows.length };
        });
        asUser(MALLORY, "sess_mallory");
    });

    it("control: the owner can end her own other session", async () => {
        asUser(ALICE, "sess_alice_laptop");

        const res = await del("sess_alice_phone");

        expect(res.status).toBe(200);
        expect(rows.map((r) => r.id)).toEqual(["sess_alice_laptop", "sess_mallory"]);
    });

    it("the list holds the caller's sessions only", async () => {
        const res = await sessionsRoute.GET(new NextRequest("http://localhost:3000/api/account/sessions?userId=" + ALICE));
        const body = await res.json();

        expect(body.count).toBe(1);
        expect(body.sessions.map((s: { id: string }) => s.id)).toEqual(["sess_mallory"]);
        expect(JSON.stringify(body)).not.toContain("alice");
        // The lookup was filtered by the SESSION's user, whatever the address said.
        expect(db.userSession.findMany.mock.calls[0][0].where.userId).toBe(MALLORY);
    });

    it("ending someone else's session: not found, and it is still there", async () => {
        const res = await del("sess_alice_phone");

        expect(res.status).toBe(404);
        expect(rows).toHaveLength(3);
        expect(db.userSession.deleteMany.mock.calls[0][0].where).toEqual({ id: "sess_alice_phone", userId: MALLORY });
    });

    it("naming the owner in the body or the address changes nothing", async () => {
        const res = await del("sess_alice_phone", `?userId=${ALICE}`, { userId: ALICE, ownerId: ALICE });

        expect(res.status).toBe(404);
        expect(rows).toHaveLength(3);
        expect(db.userSession.deleteMany.mock.calls[0][0].where.userId).toBe(MALLORY);
    });

    it("the answer for someone else's session is the same as for one nobody has (no hint that it exists)", async () => {
        const theirs  = await del("sess_alice_phone");
        const nobodys = await del("sess_that_never_existed");

        expect(theirs.status).toBe(nobodys.status);
        expect(await theirs.text()).toBe(await nobodys.text());
    });

    it("'sign out from all devices' ends the caller's sessions and leaves everybody else's", async () => {
        const res = await sessionsRoute.DELETE(
            new NextRequest("http://localhost:3000/api/account/sessions?userId=" + ALICE, {
                method:  "DELETE",
                headers: { "Content-Type": "application/json" },
                body:    JSON.stringify({ userId: ALICE }),
            }),
        );

        expect(res.status).toBe(200);
        expect(rows.map((r) => r.id)).toEqual(["sess_alice_laptop", "sess_alice_phone"]);
        expect(db.userSession.deleteMany.mock.calls[0][0].where).toEqual({ userId: MALLORY });
    });
});
