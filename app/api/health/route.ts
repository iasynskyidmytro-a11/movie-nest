import { NextResponse } from "next/server";
import { errorKind } from "@/lib/error-kind";
import { noStore } from "@/lib/no-store";
import { prisma } from "@/lib/prisma";
import { UNAVAILABLE_MESSAGE } from "@/lib/retry-after";

const ANSWER_LIMIT_MS = 2000;

/** The answer of the check under way; null when no query is running. */
let check: Promise<boolean> | null = null;

/**
 * One query at a time for the whole process, shared by everybody who asks.
 *
 * The time limit ends the wait and not the query: Prisma cannot cancel one, and
 * a query sent into a connection that has gone silent does not end by itself.
 * So the check stays in place until its query has really ended. A new query at
 * each request would take one connection of the pool after another.
 */
function databaseAnswers(): Promise<boolean> {
    if (check) return check;

    const problem = (async () => {
        await prisma.$queryRaw`SELECT 1`;
        return null;
    })().catch(errorKind);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeLimit = new Promise<string>((resolve) => {
        timer = setTimeout(resolve, ANSWER_LIMIT_MS, `no answer in ${ANSWER_LIMIT_MS} ms`);
    });

    check = Promise.race([problem, timeLimit]).then((what) => {
        if (what !== null) console.error(`[health] the database does not answer (${what})`);
        return what === null;
    });
    void problem.then(() => {
        clearTimeout(timer);
        check = null;
    });
    return check;
}

/**
 * Public: can this instance of the app reach its database? The contract:
 * docs/project-context/API_FLOW.md, "Health check".
 */
export const GET = noStore(async function GET() {
    return (await databaseAnswers())
        ? NextResponse.json({ status: "ok" })
        : NextResponse.json({ error: UNAVAILABLE_MESSAGE }, { status: 503 });
});
