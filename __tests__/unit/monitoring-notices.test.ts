import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Channels } from "@/lib/monitoring/channels";
import { Notices, type IncidentToTell } from "@/lib/monitoring/notices";

/**
 * What the owner is told and when, with a clock that the test moves and with channels
 * that only remember. That it is asked for once a minute, and what it asks the database:
 * `monitoring-collector.test.ts`. The requests themselves: `monitoring-channels.test.ts`.
 */

const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const START = Date.UTC(2027, 0, 1, 3, 15);
const DOWN = Object.assign(new Error("FAKE: the server at FAKE-host refuses FAKE-user with the password FAKE-password"), { name: "PrismaClientInitializationError", errorCode: "P1001" });

let notices: Notices;
let messages: string[];
let signals: Array<"alive" | "in order" | "failing">;
/** What Telegram says to a message: null when it takes it. */
let telegram: () => Promise<string | null>;
let logged: string[];

const channels = (more: Partial<Channels> = {}): Channels => ({
    telegram: async (text) => {
        const problem = await telegram();
        if (problem === null) messages.push(text);
        return problem;
    },
    heartbeat:     async () => { signals.push("alive"); return null; },
    telegramCheck: async (isInOrder) => { signals.push(isInOrder ? "in order" : "failing"); return null; },
    ...more,
});

beforeEach(() => {
    vi.useFakeTimers({ now: START, toFake: ["Date"] });
    [messages, signals, logged] = [[], [], []];
    for (const method of ["error", "warn"] as const) vi.spyOn(console, method).mockImplementation((line: string) => { logged.push(line); });
    telegram = async () => null;
    notices = new Notices("commit a1b2c3d4e5f6", channels());
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/** So many minutes go by, with the work of each. */
async function pass(ms: number, each: () => void = () => {}): Promise<void> {
    for (const end = Date.now() + ms; Date.now() < end;) {
        vi.setSystemTime(Date.now() + MINUTE);
        each();
        notices.signal();
        await notices.send();
    }
}
/** The first line of what was said since the last call. */
const titles = () => messages.splice(0).map((text) => text.split("\n")[2]);

const incident = (n: number, more: Partial<IncidentToTell> = {}): IncidentToTell => ({
    id: `INC-0000000${n}`, operation: `[x] ${n} failed`, kind: "TypeError", openedAt: new Date(), lastSeenAt: new Date(), toldAt: null, isOpen: true, errors: 1,
    version: "commit a1b2c3d4e5f6", description: null, place: null, ...more,
});

describe("PostgreSQL", () => {
    it("is told of after two failed minutes in a row, once, and its recovery once, with how long it lasted", async () => {
        notices.databaseFailed(DOWN);
        await pass(MINUTE);
        expect(messages).toEqual([]);

        await pass(30 * MINUTE, () => notices.databaseFailed(DOWN));
        expect(messages.splice(0)).toEqual([[
            "Movie Nest Monitoring", "", "🔴 A service fails", "",
            "Service: PostgreSQL", "Since: 01.01.2027 03:15 UTC",
            "Error: PrismaClientInitializationError P1001 - the database server cannot be reached", "Version: a1b2c3d",
        ].join("\n")]);

        await pass(3 * MINUTE, () => notices.databaseWorks());
        expect(messages).toEqual([["Movie Nest Monitoring", "", "🟢 A service works again", "", "Service: PostgreSQL", "Lasted: 32 min"].join("\n")]);
    });

    it("single failed minutes bring nothing", async () => {
        let minute = 0;
        await pass(HOUR, () => (minute++ % 2 === 0 ? notices.databaseFailed(DOWN) : notices.databaseWorks()));
        expect(messages).toEqual([]);
    });
});

describe("TMDb", () => {
    it.each(["limited", "token_refused", "server_error", "timeout", "no_answer", "unreadable", "not_asked"] as const)("nothing but failures (%s) for 5 minutes, three at the least", async (end) => {
        notices.count(`tmdb.ended.${end}`);
        await pass(6 * MINUTE);
        notices.count(`tmdb.ended.${end}`);
        await pass(MINUTE);
        expect(messages).toEqual([]);

        notices.count(`tmdb.ended.${end}`);
        await pass(MINUTE);
        expect(titles()).toEqual(["🔴 A service fails"]);
    });

    it("many failures within 5 minutes bring nothing, and hours without a call change nothing", async () => {
        await pass(4 * MINUTE, () => { for (let i = 0; i < 50; i++) notices.count("tmdb.ended.timeout"); });
        await pass(5 * HOUR);
        expect(messages).toEqual([]);

        notices.count("tmdb.ended.timeout");
        await pass(5 * HOUR);
        expect(titles()).toEqual(["🔴 A service fails"]);
    });

    it.each(["ok", "not_found"] as const)("one answer (%s) ends the count, and the failure", async (answer) => {
        await pass(4 * MINUTE, () => notices.count("tmdb.ended.server_error"));
        notices.count(`tmdb.ended.${answer}`);
        await pass(4 * MINUTE, () => notices.count("tmdb.ended.server_error"));
        expect(messages).toEqual([]);

        await pass(3 * MINUTE, () => notices.count("tmdb.ended.server_error"));
        notices.count(`tmdb.ended.${answer}`);
        await pass(MINUTE);
        expect(titles()).toEqual(["🔴 A service fails", "🟢 A service works again"]);
    });

    it("a request of ours that is refused says nothing of TMDb", async () => {
        await pass(20 * MINUTE, () => notices.count("tmdb.ended.refused"));
        expect(messages).toEqual([]);

        await pass(6 * MINUTE, () => { notices.count("tmdb.ended.timeout"); notices.count("tmdb.ended.refused"); });
        expect(titles()).toEqual(["🔴 A service fails"]);
    });
});

describe("the mail", () => {
    it("the first failure is told of with its kind, the next ones are not, and the first mail that is taken ends it", async () => {
        await pass(3 * MINUTE, () => notices.mailFailed("EAUTH 535 at AUTH PLAIN (not accepted by the mail server)"));
        expect(messages.splice(0)).toEqual([expect.stringContaining("Service: Mail\nSince: 01.01.2027 03:16 UTC\nError: EAUTH 535 at AUTH PLAIN (not accepted by the mail server)\n")]);

        notices.count("mail.sent");
        await pass(3 * MINUTE);
        expect(titles()).toEqual(["🟢 A service works again"]);
    });
});

describe("an incident", () => {
    it("is told of once, with what is known of it", async () => {
        notices.setIncidents([incident(7, {
            operation: "[request] GET /api/people/[id] failed (route)", kind: "PrismaClientKnownRequestError P2022",
            description: "a column is missing: a migration may not have been applied", place: "lib/media-item-service.ts:218:14",
        })]);
        await pass(3 * MINUTE);

        expect(messages).toEqual([[
            "Movie Nest Monitoring", "", "🔴 New incident", "",
            "Incident: INC-00000007", "Service: Application", "Where: [request] GET /api/people/[id] failed (route)",
            "Error: PrismaClientKnownRequestError P2022 - a column is missing: a migration may not have been applied",
            "File: lib/media-item-service.ts:218", "Version: a1b2c3d", "Time: 01.01.2027 03:15 UTC", "Details: npm run monitoring INC-00000007",
        ].join("\n")]);
    });

    it("what is not known is left out, and the common one names no place: each of its stacks is another error", async () => {
        notices.setIncidents([incident(1, { version: null })]);
        await pass(MINUTE);
        notices.setIncidents([incident(2, { operation: "many different errors", kind: "various", description: "x", place: "lib/x.ts:1:1" })]);
        await pass(MINUTE);

        expect(messages[0]).not.toMatch(/File|Version|null/);
        expect(messages[1]).toContain("Where: many different errors\nError: various\nVersion:");
    });

    it("one that was closed before anybody was told is told of all the same", async () => {
        notices.setIncidents([incident(1, { isOpen: false, lastSeenAt: new Date(START - 2 * DAY) })]);
        await pass(DAY + HOUR);
        expect(titles()).toEqual(["🔴 New incident"]);
    });

    it("counts as told once Telegram has confirmed it, and the database is asked to note that until it has", async () => {
        telegram = async () => "HTTP 500";
        notices.setIncidents([incident(1)]);
        await pass(3 * MINUTE);
        expect(notices.toMark).toEqual([]);

        telegram = async () => null;
        await pass(MINUTE);
        expect([notices.toMark, messages.length]).toEqual([["INC-00000001"], 1]);
        // Read again before the mark was written.
        notices.setIncidents([incident(1)]);
        await pass(MINUTE);
        expect([notices.toMark, messages.length]).toEqual([["INC-00000001"], 1]);

        notices.marked(["INC-00000001"]);
        expect(notices.toMark).toEqual([]);
    });
});

describe("several things", () => {
    it("that are new at once are one message with ten lines, and count as told", async () => {
        for (let i = 0; i < 2; i++) notices.databaseFailed(DOWN);
        notices.setIncidents(Array.from({ length: 12 }, (_, i) => incident(i)));
        await pass(3 * MINUTE);

        expect(messages).toHaveLength(1);
        const lines = messages[0].split("\n");
        expect(lines.slice(2, 6)).toEqual([
            "News: 13", "",
            "🔴 PostgreSQL fails since 01.01.2027 03:15 UTC: PrismaClientInitializationError P1001 - the database server cannot be reached",
            "🔴 INC-00000000: [x] 0 failed, TypeError",
        ]);
        expect(lines.slice(13)).toEqual(["🔴 INC-00000008: [x] 8 failed, TypeError", "and 3 more", "", "Details: npm run monitoring"]);
        expect(notices.toMark).toHaveLength(12);
    });

    it("a message never gets longer than Telegram takes", async () => {
        notices.setIncidents(Array.from({ length: 50 }, (_, i) => incident(i, { operation: "x".repeat(5000), kind: "y".repeat(5000) })));
        await pass(MINUTE);
        notices.setIncidents([incident(77, { operation: "x".repeat(5000), kind: "y".repeat(5000) })]);
        await pass(MINUTE);

        expect(messages).toHaveLength(2);
        for (const text of messages) expect(text.length).toBeLessThan(4096);
    });
});

describe("the reminder", () => {
    /** The errors of the incidents that are still coming, as the hourly look would find them. */
    const goOn = (...numbers: number[]) => () => notices.setIncidents(numbers.map((n) => incident(n, { toldAt: told, lastSeenAt: new Date(), errors: 10 * n })));
    let told: Date;
    beforeEach(() => { told = new Date(START); });

    it("one a day with everything that is open, the services first, then the incidents as they were read", async () => {
        notices.mailFailed("x");
        await pass(MINUTE);
        expect(titles()).toEqual(["🔴 A service fails"]);
        told = new Date();
        notices.setIncidents([incident(2, { toldAt: told, errors: 20, lastSeenAt: new Date(START + DAY) }), incident(1, { toldAt: told, errors: 10, lastSeenAt: new Date(START + DAY) })]);
        await pass(DAY - MINUTE);
        expect(messages).toEqual([]);

        await pass(MINUTE);
        expect(messages.splice(0)).toEqual([[
            "Movie Nest Monitoring", "", "🟠 Still open: 3", "",
            "Mail, since 01.01.2027 03:15 UTC", "INC-00000002: [x] 2 failed, errors: 20", "INC-00000001: [x] 1 failed, errors: 10", "", "Details: npm run monitoring",
        ].join("\n")]);
        expect(notices.toMark).toEqual(["INC-00000002", "INC-00000001"]);

        await pass(DAY - MINUTE);
        expect(messages).toEqual([]);
        await pass(MINUTE);
        expect(titles()).toEqual(["🟠 Still open: 1"]);
    });

    it("an error that came once is no reason for one, however late it is closed", async () => {
        notices.setIncidents([incident(1)]);
        await pass(3 * DAY);
        expect(titles()).toEqual(["🔴 New incident"]);
    });

    it("nothing open, no reminder; an incident that goes on brings one", async () => {
        await pass(3 * DAY);
        expect(messages).toEqual([]);

        told = new Date();
        await pass(DAY, goOn(1));
        expect(titles()).toEqual(["🟠 Still open: 1"]);
    });
});

describe("Telegram that does not take a message", () => {
    it("every other one: not more than two lines in ten minutes", async () => {
        let asked = 0;
        telegram = async () => (asked++ % 2 === 0 ? "HTTP 500" : null);
        let minute = 0;
        await pass(HOUR, () => (Math.floor(minute++ / 2) % 2 === 0 ? notices.mailFailed("x") : notices.count("mail.sent")));

        expect(messages.length).toBeGreaterThan(20);
        expect(logged.length).toBeLessThanOrEqual(12);
    });

    it("is tried again every minute, in the words that are true then; the log has one line when it begins and one when it ends", async () => {
        const asked = vi.fn(async (): Promise<string | null> => "HTTP 429");
        telegram = asked;
        for (let i = 0; i < 2; i++) notices.databaseFailed(DOWN);
        await pass(5 * MINUTE);
        expect(asked).toHaveBeenCalledTimes(5);
        notices.mailFailed("x");
        asked.mockResolvedValue(null);
        await pass(5 * MINUTE);

        expect(titles()).toEqual(["News: 2"]);
        expect(logged).toEqual(["[monitoring] the sending to Telegram fails and is tried again: HTTP 429", "[monitoring] the sending to Telegram works again"]);
    });

    it("fails its check once the first failed attempt is 15 minutes old; the heartbeat goes on, and both are in order after a message was taken", async () => {
        telegram = async () => "TimeoutError";
        notices.setIncidents([incident(1)]);
        await pass(15 * MINUTE);
        expect(signals.splice(0)).toEqual(["alive", "alive", "alive"]);
        await pass(10 * MINUTE);
        expect(signals.splice(0)).toEqual(["alive", "failing", "alive", "failing"]);

        telegram = async () => null;
        await pass(5 * MINUTE);
        expect(signals).toEqual(["alive", "in order"]);
    });

    it("what waited for it is over: its check goes on failing, and only a message of its own that was taken, tried once a minute, ends that", async () => {
        const asked = vi.fn(async (): Promise<string | null> => "HTTP 500");
        telegram = asked;
        notices.mailFailed("x");
        await pass(2 * MINUTE);
        notices.count("mail.sent");
        await pass(28 * MINUTE);
        expect(asked).toHaveBeenCalledTimes(30);
        expect(signals.splice(0)).toEqual(["alive", "alive", "alive", "alive", "failing", "alive", "failing", "alive", "failing"]);
        expect(logged).toEqual(["[monitoring] the sending to Telegram fails and is tried again: HTTP 500"]);

        asked.mockResolvedValue(null);
        await pass(DAY);
        expect(messages).toEqual([["Movie Nest Monitoring", "", "🟢 A service works again", "", "Service: Telegram delivery", "Lasted: 30 min"].join("\n")]);
        expect(asked).toHaveBeenCalledTimes(31);
        expect(signals.filter((signal) => signal !== "alive")).toEqual(Array(288).fill("in order"));
        expect(logged.slice(1)).toEqual(["[monitoring] the sending to Telegram works again"]);
    });

    it("a service that fails and works by turns does not begin its 15 minutes anew", async () => {
        telegram = async () => "HTTP 500";
        let minute = 0;
        await pass(30 * MINUTE, () => (Math.floor(minute++ / 2) % 2 === 0 ? notices.mailFailed("x") : notices.count("mail.sent")));

        expect(signals.filter((signal) => signal !== "alive")).toEqual(["failing", "failing", "failing"]);
    });

    it("a short failure never fails its check, and the next one has a line with its own reason", async () => {
        telegram = async () => "TimeoutError";
        notices.mailFailed("x");
        await pass(MINUTE);
        notices.count("mail.sent");
        telegram = async () => null;
        await pass(DAY);
        telegram = async () => "HTTP 401";
        notices.mailFailed("x");
        await pass(MINUTE);

        expect(titles()).toEqual(["🟢 A service works again"]);
        expect(signals).not.toContain("failing");
        expect(logged).toEqual([
            "[monitoring] the sending to Telegram fails and is tried again: TimeoutError",
            "[monitoring] the sending to Telegram works again",
            "[monitoring] the sending to Telegram fails and is tried again: HTTP 401",
        ]);
    });

    it("one message is under way at a time, and what changes meanwhile is told after it", async () => {
        let take!: (problem: null) => void;
        telegram = () => new Promise((resolve) => { take = resolve; });
        notices.mailFailed("x");
        const first = notices.send();
        notices.count("mail.sent");
        await notices.send();
        take(null);
        await first;
        telegram = async () => null;
        await pass(MINUTE);

        expect(titles()).toEqual(["🔴 A service fails", "🟢 A service works again"]);
    });

    it("a mistake in the making of a message is a line in the log, and counts as a message that did not arrive", async () => {
        notices.setIncidents([incident(1, { openedAt: new Date(NaN) })]);
        await pass(20 * MINUTE);

        expect(logged).toEqual(["[monitoring] the sending to Telegram fails and is tried again: RangeError - an impossible date is turned into text"]);
        expect(signals.at(-1)).toBe("failing");
    });
});

describe("the signals", () => {
    it("the first ones after 5 minutes, then every 5, also for days with nothing to tell", async () => {
        await pass(4 * MINUTE);
        expect(signals).toEqual([]);
        await pass(MINUTE);
        expect(signals).toEqual(["alive", "in order"]);
        await pass(2 * DAY);
        expect(signals).toHaveLength(2 + 2 * 2 * 288);
        expect(signals).not.toContain("failing");
    });

    it("one that is not confirmed is a line in the log when it begins and one when it ends, and the messages go on", async () => {
        let problem: string | null = "an answer that does not confirm it";
        notices = new Notices("x", channels({ heartbeat: async () => problem }));
        notices.mailFailed("x");
        await pass(20 * MINUTE);
        problem = null;
        await pass(20 * MINUTE);

        expect(titles()).toEqual(["🔴 A service fails"]);
        expect(logged).toEqual([
            "[monitoring] the signal \"Heartbeat\" to Healthchecks.io fails and is tried again: an answer that does not confirm it",
            "[monitoring] the signal \"Heartbeat\" to Healthchecks.io works again",
        ]);
    });

    it("without Telegram its check gets no signal: nobody may take it for working", async () => {
        notices = new Notices("x", channels({ telegram: null }));
        notices.mailFailed("x");
        await pass(HOUR);

        expect([new Set(signals), messages, logged]).toEqual([new Set(["alive"]), [], []]);
    });
});
