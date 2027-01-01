import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openChannels, type Channels } from "@/lib/monitoring/channels";

/**
 * The requests to Telegram and to Healthchecks.io, over real connections to a server of
 * this test that stands for both. When something is sent, and in which words:
 * `monitoring-notices.test.ts`.
 */

const TOKEN = "123456:FAKE_TOKEN";
const SETTINGS = {
    TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "-100200",
    HEALTHCHECKS_HEARTBEAT_URL: "https://checks.example/FAKE-heartbeat", HEALTHCHECKS_TELEGRAM_URL: "https://checks.example/FAKE-telegram",
};
const nodeFetch = globalThis.fetch;

let server: Server;
let requests: Array<{ line: string; type: string | undefined; body: string }>;
let respond: (res: ServerResponse, req: IncomingMessage) => void;
let channels: Channels;

beforeEach(async () => {
    requests = [];
    server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => { body += chunk; });
        req.on("end", () => { requests.push({ line: `${req.method} ${req.url}`, type: req.headers["content-type"], body }); respond(res, req); });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => nodeFetch(String(url).replace(/^https:\/\/(?:api\.telegram\.org|checks\.example)\//, `http://127.0.0.1:${port}/`), init));
    channels = openChannels(SETTINGS);
});
afterEach(async () => {
    vi.restoreAllMocks();
    server.closeAllConnections();
    server.close();
    await once(server, "close");
});

const say = (status: number, body: string, headers = {}) => { respond = (res) => { res.writeHead(status, headers).end(body); }; };
/** A time limit as the channels set it, which is over sooner. */
const shortLimit = () => {
    const limit = AbortSignal.timeout.bind(AbortSignal);
    return vi.spyOn(AbortSignal, "timeout").mockImplementation(() => limit(100));
};

describe("Telegram", () => {
    it("gets the text as it is, for the chat of the setting and without a preview of links", async () => {
        say(200, '{"ok":true,"result":{}}');

        expect(await channels.telegram!("🔴 New incident\n<b>_x_</b>")).toBeNull();
        expect(requests).toEqual([{ line: `POST /bot${TOKEN}/sendMessage`, type: "application/json", body: expect.any(String) }]);
        expect(JSON.parse(requests[0].body)).toEqual({ chat_id: "-100200", text: "🔴 New incident\n<b>_x_</b>", link_preview_options: { is_disabled: true } });
    });

    it.each([
        [401, '{"ok":false,"description":"FAKE"}', "HTTP 401"],
        [429, '{"ok":false,"parameters":{"retry_after":5}}', "HTTP 429"],
        [500, "FAKE", "HTTP 500"],
        [200, '{"ok":false,"description":"FAKE"}', "an answer that does not confirm it"],
        [200, "null", "an answer that does not confirm it"],
        [200, "<html>FAKE</html>", "SyntaxError - a text is not JSON"],
    ])("%i with %s: not taken, and the reason has nothing of the answer", async (status, body, reason) => {
        say(status, body);

        expect(await channels.telegram!("x")).toBe(reason);
        expect(requests).toHaveLength(1);
    });
});

describe("Healthchecks.io", () => {
    it("a signal is a request without a body; a failure has an address of its own", async () => {
        say(200, "OK\n");

        expect([await channels.heartbeat!(), await channels.telegramCheck!(true), await channels.telegramCheck!(false)]).toEqual([null, null, null]);
        expect(requests.map(({ line, body }) => [line, body])).toEqual([["POST /FAKE-heartbeat", ""], ["POST /FAKE-telegram", ""], ["POST /FAKE-telegram/fail", ""]]);
    });

    it.each([
        [200, "OK (not found)", "an answer that does not confirm it"],
        [200, "OK (rate limited)", "an answer that does not confirm it"],
        [404, "OK", "HTTP 404"],
    ])("%i with \"%s\" confirms nothing", async (status, body, reason) => {
        say(status, body);

        expect(await channels.heartbeat!()).toBe(reason);
    });
});

describe("a service that cannot be reached, or does not behave", () => {
    const all = () => Promise.all([channels.telegram!("FAKE text"), channels.heartbeat!(), channels.telegramCheck!(false)]);

    it.each<[string, (res: ServerResponse) => void]>([
        ["does not answer", () => {}],
        ["begins an answer and does not end it", (res) => { res.writeHead(200).write("O"); }],
        ["breaks the connection off", (res) => { res.destroy(); }],
        ["sends us to another address", (res) => { res.writeHead(302, { Location: "https://checks.example/FAKE-other" }).end(); }],
    ])("one that %s: an answer of ours in time, without the text, the token or an address", async (_what, answer) => {
        const limits = shortLimit();
        respond = answer;

        const reasons = await all();

        expect(limits.mock.calls).toEqual([[10_000], [10_000], [10_000]]);
        for (const reason of reasons) expect(reason).toMatch(/^\w*Error\b/);
        expect(reasons.join("\n")).not.toMatch(/FAKE|123456|example|telegram\.org|127\.0\.0\.1/);
        expect(requests).toHaveLength(3);
    });

    it("nothing listens there", async () => {
        vi.mocked(globalThis.fetch).mockImplementation((_url, init) => nodeFetch("http://127.0.0.1:1/FAKE", init));

        expect((await all()).join("\n")).not.toMatch(/FAKE|127\.0\.0\.1/);
    });
});

it("a channel whose setting is missing does not exist; Telegram needs both of its own", () => {
    const none = { TELEGRAM_BOT_TOKEN: null, TELEGRAM_CHAT_ID: null, HEALTHCHECKS_HEARTBEAT_URL: null, HEALTHCHECKS_TELEGRAM_URL: null };

    expect(openChannels(none)).toEqual({ telegram: null, heartbeat: null, telegramCheck: null });
    expect(openChannels({ ...none, TELEGRAM_BOT_TOKEN: TOKEN }).telegram).toBeNull();
    expect(openChannels({ ...none, TELEGRAM_CHAT_ID: "1" }).telegram).toBeNull();
});
