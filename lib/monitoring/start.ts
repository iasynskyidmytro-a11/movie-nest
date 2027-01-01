import { appVersion } from "@/lib/app-version";
import { createPrismaClient } from "@/lib/create-prisma-client";
import { readNoticeSettings, type NoticeSettings } from "@/lib/env";
import { MONITOR, type Monitor } from "@/lib/monitoring";
import { openChannels } from "@/lib/monitoring/channels";
import { Collector } from "@/lib/monitoring/collector";
import { MonitoringStore } from "@/lib/monitoring/store";

const WITHOUT: Record<keyof NoticeSettings, string> = {
    TELEGRAM_BOT_TOKEN:         "nobody is told of a failure by Telegram",
    TELEGRAM_CHAT_ID:           "nobody is told of a failure by Telegram",
    HEALTHCHECKS_HEARTBEAT_URL: "nobody is told when this server stands still",
    HEALTHCHECKS_TELEGRAM_URL:  "nobody is told when Telegram takes no message",
};

/**
 * Starts the monitoring of this process. Called once, from `instrumentation.ts`,
 * when a server starts in production. Calling it again changes nothing.
 */
export function startMonitoring(): void {
    const holder = globalThis as unknown as Record<symbol, Monitor | undefined>;
    if (holder[MONITOR]) return;
    // A connection of its own: the requests of the visitors never wait for one
    // that the monitoring holds, and a statement of its is ended sooner. Without
    // `log` its failures write no line of their own.
    const db = createPrismaClient({ connections: 1, statementTimeoutMs: 2000, lockTimeoutMs: 1000 });
    const settings = readNoticeSettings();
    for (const name of Object.keys(WITHOUT) as Array<keyof NoticeSettings>) {
        if (settings[name] === null) console.warn(`[env] ${name} is not set or not in the form of one: ${WITHOUT[name]}`);
    }
    const collector = new Collector(new MonitoringStore(db), appVersion(), openChannels(settings));
    holder[MONITOR] = collector;
    collector.start();
}
