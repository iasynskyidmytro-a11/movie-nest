import { Prisma, type PrismaClient } from "@prisma/client";
import { CACHE_KINDS, COUNTER_NAMES, SUBSYSTEMS, type CounterName } from "@/lib/monitoring/counter-names";
import type { StoredVariant } from "@/lib/monitoring/incidents";
import { HOURLY_INCREMENTS, HOURS_KEPT_DAYS } from "@/lib/monitoring/store";

/**
 * What the monitoring has collected, as Markdown: a summary, or one incident with
 * all that is known of it. Reads only. Beside every number stands what it does not
 * say, because the reader is often an AI agent that has nothing else.
 */

type Reader = Prisma.TransactionClient;
type Incident = Prisma.IncidentGetPayload<object>;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS  = 24 * HOUR_MS;

const time = (at: Date) => `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
const day  = (at: Date) => at.toISOString().slice(0, 10);
const code = (text: string) => `\`${text}\``;
/** An incident is written first and its count with the next minute. */
const times = (errors: number | undefined) => errors ?? "not written yet";
const share = (part: number, whole: number) => (whole === 0 ? "-" : `${((part / whole) * 100).toFixed(1)}%`);

function table(head: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number>>): string {
    return [head, head.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
}

/** One look at the database: all the numbers of a report are of the same moment. */
export function readReport(db: PrismaClient, what?: string): Promise<string> {
    return db.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        if (what === undefined) return summary(tx);
        const found = await tx.incident.findMany({ where: /^\d+$/.test(what) ? { codes: { has: what } } : { id: what.toUpperCase() } });
        if (found.length === 0) return notFound(what);
        return (await Promise.all(found.map((incident) => describe(tx, incident)))).join("\n\n");
    }, { isolationLevel: "RepeatableRead", timeout: 60_000 });
}

function notFound(what: string): string {
    return [
        `# Nothing is stored for ${code(what)}`,
        "",
        "- Only an error of the app's own code becomes an incident. A failure of the database or of TMDb is counted alone: see the summary, and the log of the server.",
        "- An incident keeps the last 50 codes shown on pages. It is deleted 180 days after it was closed.",
        "- A new error is written within a minute, later when the database could not be reached.",
    ].join("\n");
}

// ── the numbers ──────────────────────────────────────────────────────────────

type Counts = (name: CounterName) => number;

/** What the counters brought between two full hours. */
async function countsBetween(tx: Reader, from: Date, to: Date): Promise<Counts> {
    const rows = await tx.$queryRaw<Array<{ name: string; sum: number }>>`
        SELECT "name", sum("increment")::float8 AS "sum" FROM (${HOURLY_INCREMENTS}) h
        WHERE "startsAt" >= ${from} AND "startsAt" < ${to} GROUP BY "name"`;
    const sums = new Map(rows.map(({ name, sum }) => [name, sum]));
    return (name) => sums.get(name) ?? 0;
}

const NUMBERS: ReadonlyArray<readonly [what: string, name: CounterName]> = [
    ...SUBSYSTEMS.map((subsystem) => [
        { app: "Errors of the code", database: "Errors of the database", tmdb: "Errors of TMDb", mail: "Errors of the mail", visitor: "Broken off by a visitor or by Google" }[subsystem],
        `errors.${subsystem}`,
    ] as const),
    ["Answers with 500", "answers.500"],
    ["Failed queries", "database.failed_queries"],
    ["Calls of TMDb", "tmdb.calls"],
    ["- requests over the network", "tmdb.attempts"],
    ["- repeated after 429", "tmdb.retries.limited"],
    ["- repeated after 5xx", "tmdb.retries.server_error"],
    ["- repeated without an answer", "tmdb.retries.no_answer"],
    ["- ended well", "tmdb.ended.ok"],
    ["- ended: TMDb does not have it", "tmdb.ended.not_found"],
    ["- ended: 429", "tmdb.ended.limited"],
    ["- ended: the token refused", "tmdb.ended.token_refused"],
    ["- ended: refused otherwise", "tmdb.ended.refused"],
    ["- ended: 5xx", "tmdb.ended.server_error"],
    ["- ended: out of time", "tmdb.ended.timeout"],
    ["- ended: no answer", "tmdb.ended.no_answer"],
    ["- ended: an answer that cannot be read", "tmdb.ended.unreadable"],
    ["- ended: not asked, a setting is wrong", "tmdb.ended.not_asked"],
    ["Refused with 429: Actions", "refused.actions"],
    ["Refused with 429: Reads", "refused.reads"],
    ["Refused with 429: Recommendations", "refused.recommendations"],
    ["Mails sent", "mail.sent"],
    ["Mails that failed", "mail.failed"],
    ["Mails over the limit of the day", "mail.over_limit"],
    ["Starts of the process", "process.starts"],
    ["Minutes the processes were up", "process.minutes"],
];

/**
 * The errors that are counted for each service. TMDb needs both: an answer that turns out
 * to be unusable is an error of a call that ended well, and a call that failed is no
 * error when what was stored went to the visitor. A mail that fails is counted where
 * it is sent and not reported as an error: `errors.mail` does not have it.
 */
const FAILURES: ReadonlyArray<readonly [what: string, names: readonly CounterName[]]> = [
    ["Errors of the database", ["errors.database"]],
    ["Errors of TMDb", ["errors.tmdb"]],
    ["Calls of TMDb that failed", COUNTER_NAMES.filter((name) => name.startsWith("tmdb.ended.") && name !== "tmdb.ended.ok" && name !== "tmdb.ended.not_found")],
    ["Mails that failed", ["mail.failed"]],
];

/** The hours that have one of these, the last one first. */
async function failedHours(tx: Reader, from: Date, to: Date): Promise<string> {
    const rows = await tx.$queryRaw<Array<{ startsAt: Date; name: CounterName; sum: number }>>`
        SELECT "startsAt", "name", sum("increment")::float8 AS "sum" FROM (${HOURLY_INCREMENTS}) h
        WHERE "startsAt" >= ${from} AND "startsAt" < ${to} AND "name" = ANY(${FAILURES.flatMap(([, names]) => names)}::text[])
        GROUP BY "startsAt", "name" HAVING sum("increment") > 0 ORDER BY "startsAt" DESC`;
    if (rows.length === 0) return "None.";
    return table(
        ["Hour that begins", ...FAILURES.map(([what]) => what)],
        [...Map.groupBy(rows, ({ startsAt }) => time(startsAt))].map(([hour, counts]) => [
            hour, ...FAILURES.map(([, names]) => counts.reduce((all, { name, sum }) => (names.includes(name) ? all + sum : all), 0)),
        ]),
    );
}

function cacheRow(kind: (typeof CACHE_KINDS)[number], counts: Counts): Array<string | number> {
    const [stored, expired, missing, old] = (["stored", "expired", "missing", "old_served"] as const).map((result) => counts(`cache.${kind}.${result}`));
    const reads = stored + expired + missing;
    return [kind.replace("_", " "), reads, share(stored, reads), expired, missing, old];
}

// ── the summary ──────────────────────────────────────────────────────────────

const INCIDENTS_SHOWN = 30;
const DAYS_SHOWN = 14;

async function summary(tx: Reader): Promise<string> {
    const now = new Date();
    const nextHour = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS + HOUR_MS);
    const lastDay = await countsBetween(tx, new Date(nextHour.getTime() - DAY_MS), nextHour);
    const weekAgo = new Date(nextHour.getTime() - 7 * DAY_MS);
    const lastWeek = await countsBetween(tx, weekAgo, nextHour);
    const openCount = await tx.incident.count({ where: { openKey: { not: null } } });
    const open = await tx.incident.findMany({ where: { openKey: { not: null } }, orderBy: { lastSeenAt: "desc" }, take: INCIDENTS_SHOWN });
    const errors = await errorCounts(tx, open.map(({ id }) => id));

    return [
        `# Monitoring, ${time(now)}`,
        "",
        `## Open incidents: ${openCount}`,
        "",
        openCount === 0 ? "None." : table(
            ["Incident", "What failed", "Error", "Times", "First", "Last"],
            open.map(({ id, operation, kind, openedAt, lastSeenAt }) => [id, code(operation), code(kind), times(errors.get(id)), time(openedAt), time(lastSeenAt)]),
        ),
        ...(openCount > open.length ? ["", `${openCount - open.length} more are open; the last ones seen are shown.`] : []),
        "",
        `One of them in full: ${code("npm run monitoring INC-...")}, or with the code that a page showed.`,
        "",
        "## Counters",
        "",
        table(["", "24 hours", "7 days"], NUMBERS.map(([what, name]) => [what, lastDay(name), lastWeek(name)])),
        "",
        "## Hours with errors of the database, TMDb or the mail, 7 days",
        "",
        await failedHours(tx, weekAgo, nextHour),
        "",
        "## Stored data of TMDb, 7 days",
        "",
        table(["Data", "Reads", "Served as stored", "Out of date", "Not there", "Old data served, TMDb failed or was not asked"], CACHE_KINDS.map((kind) => cacheRow(kind, lastWeek))),
        "",
        `## Days (UTC), the last ${DAYS_SHOWN}`,
        "",
        await days(tx, new Date(now.getTime() - DAYS_SHOWN * DAY_MS)),
        "",
        "## What the numbers do not say",
        "",
        "- They are written once a minute: the last minute can be missing. An end of the process that was not in order loses up to a minute more.",
        "- A process that cannot reach the database keeps its numbers, for 48 hours by the hour. What is older counts for the oldest of them: the sum is right, the hour is not.",
        "- The current hour is in both columns, so \"24 hours\" is 23 full ones and what there is of this one.",
        "- An hour that is not in the table of the hours can have had a failure all the same. Perhaps nobody asked the service. And some failures stand in the log alone: of the database, when only the limits of the requests, `/api/health` or the writing of the monitoring met them; of TMDb, when its answer could not be used and stored data was served.",
        "- An hour that is in that table does not say that the service was down. A call that TMDb refused because of what was asked (\"refused otherwise\") counts as well, and so does a mail to an address that the mail server refused. Mails over the limit of the day are not in the table.",
        "- Minutes up are those of all processes together. Fewer than 1,440 a day mean that none was running for a time, or that its last numbers are lost.",
        "- Active users are counted once a day by the sessions that are left then: somebody whose sessions have all been ended, by signing out for instance, can be missing.",
        "- Errors in a browser, errors of the build and those before the start are not collected. Requests of the scripts to TMDb are not counted, nor is the page for the transfer of a library.",
    ].join("\n");
}

async function errorCounts(tx: Reader, ids: string[]): Promise<Map<string, number>> {
    const rows = await tx.$queryRaw<Array<{ name: string; sum: number }>>`
        SELECT "name", sum("value")::float8 AS "sum" FROM "MonitoringCounter"
        WHERE "period" = 'total' AND "name" = ANY(${ids}::text[]) GROUP BY "name"`;
    return new Map(rows.map(({ name, sum }) => [name, sum]));
}

async function days(tx: Reader, from: Date): Promise<string> {
    const rows = await tx.monitoringCounter.findMany({ where: { period: "day", startsAt: { gte: from } }, orderBy: { startsAt: "desc" } });
    if (rows.length === 0) return "No day is finished yet.";
    const byDay = new Map<string, Map<string, number>>();
    for (const { startsAt, name, value } of rows) {
        const values = byDay.get(day(startsAt)) ?? new Map<string, number>();
        byDay.set(day(startsAt), values.set(name, Number(value)));
    }
    const COLUMNS: ReadonlyArray<readonly [string, readonly string[]]> = [
        ["Errors of the code", ["errors.app"]], ["500", ["answers.500"]], ["Calls of TMDb", ["tmdb.calls"]],
        ["Refused with 429", ["refused.actions", "refused.reads", "refused.recommendations"]], ["Mails", ["mail.sent"]],
        ["Minutes up", ["process.minutes"]],
        ["Titles", ["state.titles"]], ["Users", ["state.users"]], ["Active in 24 hours, by the sessions left", ["state.active_users"]],
    ];
    return table(["Day", ...COLUMNS.map(([head]) => head), "Database, MB"], [...byDay].map(([date, values]) => {
        // The state is written at the beginning of a day, what the day brought after its end.
        const cell = (names: readonly string[]) => {
            const known = names.flatMap((name) => values.get(name) ?? []);
            const isZero = values.has("process.minutes") && !names[0].startsWith("state.");
            return known.length === 0 && !isZero ? "-" : known.reduce((sum, value) => sum + value, 0);
        };
        const bytes = values.get("state.database_bytes");
        return [date, ...COLUMNS.map(([, names]) => cell(names)), bytes === undefined ? "-" : (bytes / 1024 / 1024).toFixed(1)];
    }));
}

// ── one incident ─────────────────────────────────────────────────────────────

async function describe(tx: Reader, incident: Incident): Promise<string> {
    const { id, operation, kind, createdAt, openedAt, lastSeenAt, closedAt, closedBecause, codes, codesDropped } = incident;
    const variants = incident.variants as unknown as StoredVariant[];
    const errors = await errorCounts(tx, [id]);
    const hour = Math.floor(openedAt.getTime() / HOUR_MS) * HOUR_MS;
    const [before, during, after] = await Promise.all([-1, 0, 1].map((n) => countsBetween(tx, new Date(hour + n * HOUR_MS), new Date(hour + (n + 1) * HOUR_MS))));
    const near = await tx.incident.findMany({
        where:   { id: { not: id }, openedAt: { gte: new Date(openedAt.getTime() - HOUR_MS), lte: new Date(openedAt.getTime() + HOUR_MS) } },
        orderBy: { openedAt: "asc" },
        take:    INCIDENTS_SHOWN,
    });
    const moved = NUMBERS.filter(([, name]) => before(name) + during(name) + after(name) > 0);
    const wasUp = [before, during, after].map((counts) => counts("process.minutes"));
    const areDeleted = hour - HOUR_MS < Date.now() - HOURS_KEPT_DAYS * DAY_MS;

    return [
        `# ${id}`,
        "",
        `- What failed: ${code(operation)}`,
        `- The error: ${code(kind)}`,
        `- Times: ${times(errors.get(id))}`,
        `- First: ${time(openedAt)}. Last: ${time(lastSeenAt)}. Written into the database: ${time(createdAt)}`,
        `- ${closedAt === null ? "Open" : `Closed ${time(closedAt)}${closedBecause ? `: ${closedBecause}` : ""}`}`,
        "",
        `## Stacks: ${variants.length}`,
        "",
        ...variants.flatMap((variant, i) => [describeVariant(variant, i + 1), ""]),
        "## Codes shown on pages",
        "",
        codes.length === 0 ? "None: no page showed this error." : `${codes.join(", ")}.${codesDropped ? " Older ones were pushed out: only the last 50 are kept." : ""}`,
        "",
        "## The counters around its beginning",
        "",
        `The hour of the first error begins ${time(new Date(hour))}.`,
        "",
        areDeleted ? `They are deleted: hours are kept for ${HOURS_KEPT_DAYS} days.`
            : table(["", "The hour before", "That hour", "The hour after"], moved.map(([what, name]) => [what, before(name), during(name), after(name)])),
        "",
        "## Other incidents that began within an hour of it",
        "",
        near.length === 0 ? "None." : near.map((one) => `- ${one.id}, ${time(one.openedAt)}: ${code(one.operation)}, ${code(one.kind)}`).join("\n"),
        "",
        "## What the data does not say",
        "",
        "- Who met the error and with what input: neither is stored. The log of the server has the line with the time, and for some errors the number of the title.",
        "- The way through the libraries: a stack names our own code alone, up to 15 places of what Node.js recorded.",
        ...(variants.length >= 5 ? ["- Whether there were other stacks: five are kept, the first ones."] : []),
        ...(variants.some(({ stack }) => stack.some((place) => place.startsWith(".next/"))) ? ["- A place in `.next/` is one in the build of that version: its source was not found, or not yet."] : []),
        ...(!areDeleted && wasUp.some((minutes) => minutes < 59) ? [`- All of these hours: the processes were up for ${wasUp.join(", ")} minutes of them, as far as is written.`] : []),
    ].join("\n");
}

function describeVariant({ version, firstAt, stackVersion, operation, kind, description, query, stack }: StoredVariant, number: number): string {
    return [
        `### ${number}. First ${time(new Date(firstAt))}, ${version}`,
        "",
        ...(operation === undefined ? [] : [`- What failed: ${code(operation)}, ${code(kind ?? "")}`]),
        `- ${description ?? "There is no description for this kind of error."}`,
        ...(query === null ? [] : [`- Query: ${code(query)}`]),
        ...(stackVersion === undefined ? [] : [`- The places are those of ${stackVersion}, which found more of them. Read them in its code.`]),
        "",
        stack.length === 0 ? "No place in our code is known: the stack of the error has none." : ["```", ...stack, "```"].join("\n"),
    ].join("\n");
}
