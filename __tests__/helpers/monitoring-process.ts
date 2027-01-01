import { createPrismaClient } from "@/lib/create-prisma-client";
import { logError } from "@/lib/log-error";
import { countEvent, MONITOR, type Monitor } from "@/lib/monitoring";
import { Collector } from "@/lib/monitoring/collector";
import { MonitoringStore } from "@/lib/monitoring/store";

// A process of its own, started by `__tests__/postgres/monitoring-postgres.test.ts`:
// it meets as many errors as its first argument says, all of them the same, and ends
// in order. Not `startMonitoring`, which would need the settings of a server.

async function main() {
    const db = createPrismaClient({ url: process.env.TEST_DATABASE_URL, log: [], connections: 1, statementTimeoutMs: 2000, lockTimeoutMs: 1000 });
    const collector = new Collector(new MonitoringStore(db), "commit abc1234");
    (globalThis as unknown as Record<symbol, Monitor>)[MONITOR] = collector;
    collector.start();
    for (let i = 0; i < Number(process.argv[2]); i++) {
        logError("[test] many processes failed", new TypeError("FAKE"));
        countEvent("mail.sent");
    }
    await collector.stop();
    process.exit();
}

void main();
