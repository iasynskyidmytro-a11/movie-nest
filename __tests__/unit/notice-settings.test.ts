import { describe, expect, it, vi } from "vitest";

// The settings of the notices: one that is missing or wrong is as good as none,
// and nothing throws. What the start of the server says of it: `monitoring-start.test.ts`.

vi.stubEnv("DATABASE_URL", "postgresql://x");
vi.stubEnv("NEXTAUTH_SECRET", "x");
const { readNoticeSettings } = await import("@/lib/env");

const ALL = {
    TELEGRAM_BOT_TOKEN: "123456:AAbb-Cc_9", TELEGRAM_CHAT_ID: "-1002003004",
    HEALTHCHECKS_HEARTBEAT_URL: "https://hc.example/0f8fad5b-d9cb-469f-a165-70867728950e", HEALTHCHECKS_TELEGRAM_URL: "https://hc.example/key_1/movie-nest",
};

describe("the settings of the notices", () => {
    it("are read without the blanks around them", () => {
        expect(readNoticeSettings({ ...ALL, TELEGRAM_CHAT_ID: " -1002003004\n" })).toEqual(ALL);
        expect(readNoticeSettings({ ...ALL, TELEGRAM_CHAT_ID: "@a_channel" }).TELEGRAM_CHAT_ID).toBe("@a_channel");
    });

    it("not set", () => {
        expect(readNoticeSettings({ TELEGRAM_BOT_TOKEN: "" })).toEqual({ TELEGRAM_BOT_TOKEN: null, TELEGRAM_CHAT_ID: null, HEALTHCHECKS_HEARTBEAT_URL: null, HEALTHCHECKS_TELEGRAM_URL: null });
    });

    it.each([
        ["TELEGRAM_BOT_TOKEN", "abc"], ["TELEGRAM_BOT_TOKEN", "123:a/b"], ["TELEGRAM_BOT_TOKEN", "bot123:abc"],
        ["TELEGRAM_CHAT_ID", "my chat"],
        ["HEALTHCHECKS_HEARTBEAT_URL", "http://hc.example/1"], ["HEALTHCHECKS_HEARTBEAT_URL", "https://hc.example"], ["HEALTHCHECKS_HEARTBEAT_URL", "https://hc.example/1/"],
        ["HEALTHCHECKS_TELEGRAM_URL", "https://user:pass@hc.example/1"], ["HEALTHCHECKS_TELEGRAM_URL", "https://hc.example/1?x=1"], ["HEALTHCHECKS_TELEGRAM_URL", "https://hc.example/1#x"],
    ] as const)("%s in another form (%s) is as good as none, and the others stay", (name, value) => {
        expect(readNoticeSettings({ ...ALL, [name]: value })).toEqual({ ...ALL, [name]: null });
    });
});
