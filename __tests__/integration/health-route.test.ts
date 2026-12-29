import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";

const { queryRaw } = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: queryRaw } }));

import { GET } from "@/app/api/health/route";

const UNAVAILABLE = { error: "Temporarily unavailable. Please try again later." };

/** A query that ends only when the test says so. */
function openQuery() {
    let answer!: () => void, fail!: (error: Error) => void;
    const result = new Promise<unknown>((resolve, reject) => {
        answer = () => resolve([{ "?column?": 1 }]);
        fail = reject;
    });
    queryRaw.mockReturnValueOnce(result);
    return { answer, fail };
}

/** An error as Prisma words it, with the address of the database in its text. */
const refusedConnection = () => Object.assign(
    new Error("Can't reach database server at `db.internal:5432` (postgresql://app:not-a-real-password@db.internal/app)"),
    { name: "PrismaClientInitializationError" },
);

const ask = (times: number) => Promise.all(Array.from({ length: times }, () => GET()));

let log: MockInstance<typeof console.error>;

beforeEach(() => {
    vi.useFakeTimers();
    queryRaw.mockReset().mockResolvedValue([{ "?column?": 1 }]);
    log = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("GET /api/health", () => {
    it("the database answers: 200 and nothing but the status, not to be stored", async () => {
        const res = await GET();

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ status: "ok" });
        expect(res.headers.get("Cache-Control")).toBe("no-store");
        expect(log).not.toHaveBeenCalled();
    });

    it("the database refuses: 503 without the reason, one line in the log without the address - and 200 once it is back", async () => {
        queryRaw.mockRejectedValueOnce(refusedConnection());

        const refused = await GET();

        expect(refused.status).toBe(503);
        expect(await refused.json()).toEqual(UNAVAILABLE);
        expect(refused.headers.get("Cache-Control")).toBe("no-store");
        expect(log.mock.calls).toEqual([["[health] the database does not answer (PrismaClientInitializationError P1001)"]]);
        expect((await GET()).status).toBe(200);
    });

    it("many requests at the same moment: one query, and one line in the log when it fails", async () => {
        const query = openQuery();
        const answers = ask(20);
        query.fail(refusedConnection());

        expect((await answers).map((res) => res.status)).toEqual(Array(20).fill(503));
        expect(queryRaw).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledTimes(1);
    });

    it("the database stays silent: 503 after two seconds and not earlier", async () => {
        const query = openQuery();
        let status: number | undefined;
        void GET().then((res) => { status = res.status; });

        await vi.advanceTimersByTimeAsync(1999);
        expect(status).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(status).toBe(503);

        query.answer();
        await vi.advanceTimersByTimeAsync(0);
    });

    it.each([
        ["is answered late", (query: ReturnType<typeof openQuery>) => query.answer()],
        ["fails late",       (query: ReturnType<typeof openQuery>) => query.fail(refusedConnection())],
    ])("requests after the time limit send no second query; when the first one %s, the next request asks anew and gets 200", async (_how, end) => {
        const query = openQuery();
        const first = ask(5);
        await vi.advanceTimersByTimeAsync(2000);
        const statuses = (await first).map((res) => res.status);

        for (let minute = 0; minute < 10; minute++) {
            await vi.advanceTimersByTimeAsync(60_000);
            statuses.push(...(await ask(5)).map((res) => res.status));
        }

        expect(statuses).toEqual(Array(55).fill(503));
        expect(queryRaw).toHaveBeenCalledTimes(1);
        expect(log.mock.calls).toEqual([["[health] the database does not answer (no answer in 2000 ms)"]]);

        end(query);
        await vi.advanceTimersByTimeAsync(0);

        expect((await GET()).status).toBe(200);
        expect(queryRaw).toHaveBeenCalledTimes(2);
        expect(log).toHaveBeenCalledTimes(1);
    });
});
