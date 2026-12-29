import { logError } from "@/lib/log-error";
import { prisma } from "@/lib/prisma";

// A process of its own, started by `__tests__/infrastructure/prisma-client.test.ts`:
// three calls of the app's client fail, and each error is logged as the app logs it.
// The first two reach for the database, the third is refused by Prisma itself.

const report = (err: unknown) => logError("[test] failed", err);

async function main() {
    await prisma.user.findUnique({ where: { email: "FAKE_EMAIL" } }).catch(report);
    await prisma.$queryRaw`SELECT ${"FAKE_VALUE"}`.catch(report);
    await prisma.user.update({ where: { id: "FAKE_ID" }, data: { name: "FAKE_VALUE", emailVerified: new Date("FAKE") } }).catch(report);
    await prisma.$disconnect();
}

void main();
