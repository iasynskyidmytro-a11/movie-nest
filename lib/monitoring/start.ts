import { appVersion } from "@/lib/app-version";
import { createPrismaClient } from "@/lib/create-prisma-client";
import { MONITOR, type Monitor } from "@/lib/monitoring";
import { Collector } from "@/lib/monitoring/collector";
import { MonitoringStore } from "@/lib/monitoring/store";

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
    const collector = new Collector(new MonitoringStore(db), appVersion());
    holder[MONITOR] = collector;
    collector.start();
}
