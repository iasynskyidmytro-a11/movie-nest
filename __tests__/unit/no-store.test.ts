import { describe, it, expect } from "vitest";
import { NextResponse } from "next/server";
import { isNoStore, noStore } from "@/lib/no-store";

// The wrapper around the route handlers whose answers are not to be stored: it
// may change one header and nothing else.

describe("noStore", () => {
    it("puts Cache-Control: no-store on the answer", async () => {
        const handler = noStore(async () => NextResponse.json([{ id: 1 }]));

        const res = await handler();

        expect(res.headers.get("Cache-Control")).toBe("no-store");
    });

    it("an empty list is an answer about the account too", async () => {
        const res = await noStore(async () => NextResponse.json([]))();

        expect(res.headers.get("Cache-Control")).toBe("no-store");
        expect(await res.json()).toEqual([]);
    });

    it.each([
        [401, { error: "Not authenticated" }],
        [404, { error: "Not found" }],
        [409, { error: "Already there" }],
        [500, { error: "Failed to fetch" }],
        [503, { error: "Unavailable" }],
    ])("errors keep their status and body, and get the header as well (%i)", async (status, body) => {
        const res = await noStore(async () => NextResponse.json(body, { status }))();

        expect(res.status).toBe(status);
        expect(await res.json()).toEqual(body);
        expect(res.headers.get("Cache-Control")).toBe("no-store");
    });

    it("replaces a caching rule the handler set itself", async () => {
        const res = await noStore(async () =>
            NextResponse.json({ region: "UA" }, { headers: { "Cache-Control": "private, max-age=86400, must-revalidate" } }))();

        expect(res.headers.get("Cache-Control")).toBe("no-store");
    });

    it("leaves every other header as it was - several cookies included", async () => {
        const res = await noStore(async () => {
            const response = NextResponse.json({ ok: true }, { status: 503, headers: { "Retry-After": "30", "X-Accel-Buffering": "no" } });
            response.cookies.set("one", "", { maxAge: 0 });
            response.cookies.set("two", "", { maxAge: 0 });
            return response;
        })();

        expect(res.status).toBe(503);
        expect(res.headers.get("Retry-After")).toBe("30");
        expect(res.headers.get("X-Accel-Buffering")).toBe("no");
        expect(res.headers.get("Content-Type")).toMatch(/application\/json/);
        expect(res.headers.getSetCookie().map((c) => c.split("=")[0])).toEqual(["one", "two"]);
        expect(await res.json()).toEqual({ ok: true });
    });

    it("returns the very answer of the handler, not a copy, when its headers can be changed", async () => {
        const original = NextResponse.json({ ok: true });

        expect(await noStore(async () => original)()).toBe(original);
    });

    it("an answer whose headers cannot be changed is given again with the same status, headers and body", async () => {
        const redirect = Response.redirect("http://localhost:3000/login", 307);
        expect(() => redirect.headers.set("Cache-Control", "no-store")).toThrow();

        const res = await noStore(async () => redirect)();

        expect(res.status).toBe(307);
        expect(res.headers.get("Location")).toBe("http://localhost:3000/login");
        expect(res.headers.get("Cache-Control")).toBe("no-store");
    });

    it("a streamed answer stays a stream; with noTransform it is no-store, no-transform", async () => {
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode("data: one\n\n"));
                controller.enqueue(new TextEncoder().encode("data: two\n\n"));
                controller.close();
            },
        });
        const handler = noStore(async () => new Response(stream, {
            headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
        }), { noTransform: true });

        const res = await handler();

        expect(res.headers.get("Cache-Control")).toBe("no-store, no-transform");
        expect(res.headers.get("Content-Type")).toBe("text/event-stream");
        expect(res.headers.get("X-Accel-Buffering")).toBe("no");
        expect(await res.text()).toBe("data: one\n\ndata: two\n\n");
    });

    it("with noTransform the early answers, before any stream exists, get the same value", async () => {
        const res = await noStore(async () => NextResponse.json({ error: "Not authenticated" }, { status: 401 }), { noTransform: true })();

        expect(res.status).toBe(401);
        expect(res.headers.get("Cache-Control")).toBe("no-store, no-transform");
    });

    it("hands the handler its own arguments and accepts an answer that is not a promise", async () => {
        const seen: unknown[] = [];
        const request = new Request("http://localhost:3000/api/movies/tmdb-movie-603");
        const context = { params: Promise.resolve({ id: "tmdb-movie-603" }) };
        const handler = noStore((req: Request, ctx: typeof context) => {
            seen.push(req, ctx);
            return new Response("plain", { status: 201 });
        });

        const res = await handler(request, context);

        expect(seen).toEqual([request, context]);
        expect(res.status).toBe(201);
        expect(await res.text()).toBe("plain");
    });

    it("a handler that throws still throws - nothing is turned into an answer here", async () => {
        const handler = noStore(async () => { throw new Error("database is down"); });

        await expect(handler()).rejects.toThrow("database is down");
    });
});

describe("isNoStore", () => {
    it("knows a wrapped handler from one that is not", () => {
        const plain = async () => NextResponse.json({});

        expect(isNoStore(noStore(plain))).toBe(true);
        expect(isNoStore(plain)).toBe(false);
        for (const other of [undefined, null, "GET", {}, 42]) expect(isNoStore(other)).toBe(false);
    });

    it("the mark is not something a stray property can fake", () => {
        const plain = Object.assign(async () => NextResponse.json({}), { noStore: true, "movie-nest.no-store": true });

        expect(isNoStore(plain)).toBe(false);
    });
});
