import { Prisma, type PrismaClient } from "@prisma/client";
import type { TotalRow } from "@/lib/monitoring/counters";
import { CODES_KEPT, COMMON, VARIANTS, type IncidentDetails, type WantedIncident } from "@/lib/monitoring/incidents";
import type { IncidentToTell } from "@/lib/monitoring/notices";

/**
 * What the monitoring writes into PostgreSQL. Rules for whoever changes this file:
 *
 *  - Every statement can be repeated, and can arrive late: the caller does so when
 *    it does not know whether the first one was carried out. A total only grows,
 *    a list is joined by the ids in it, and a day is worked out anew.
 *  - The time that a limit or a deletion goes by is the database's.
 *  - `STATEMENTS` says what a call costs, the beginning and the end of a
 *    transaction included: the monitoring has a limit for all of them together.
 */

export const NEW_INCIDENTS_A_DAY = 50;
export const BATCH_ROWS = 1000;
export const HOURS_KEPT_DAYS = 90;

export const STATEMENTS = { transaction: 5, single: 1 } as const;

// Locks of PostgreSQL are told apart by a number. These have to stay the same in
// every version, or two versions that run at once do not see each other.
const NEW_INCIDENT_LOCK = 7_316_402_901;
const DAYS_LOCK         = 7_316_402_902;

/** The rows that belong to no single process. */
const NO_SERIES = "00000000-0000-0000-0000-000000000000";

/**
 * So many days are worked out once more each time, for the hours that come late: a process
 * holds them back for 48 hours (lib/monitoring/counters.ts), and a write that was under
 * way when the computer fell asleep arrives when it wakes up.
 *
 * Has to stay below `HOURS_KEPT_DAYS` by some days. A day whose hours, or the one before
 * them, are deleted already would be worked out wrong and lose its right value.
 */
const LATE_DAYS = 80;

/** Enough for the wait for a lock and the statements themselves, each of which has its own limit in the database. */
const TRANSACTION = { isolationLevel: "ReadCommitted", maxWait: 2000, timeout: 4000 } as const;

/**
 * What each hour brought: a row less the one before it, of the same counter and
 * process. Not for hours that are to be deleted: the row before them may be gone, and
 * then this is the whole total.
 */
export const HOURLY_INCREMENTS = Prisma.sql`
    SELECT "name", "startsAt",
           "value" - COALESCE(LAG("value") OVER (PARTITION BY "name", "series" ORDER BY "startsAt"), 0) AS "increment"
    FROM "MonitoringCounter"
    WHERE "period" = 'hour'`;

export class MonitoringStore {
    constructor(private readonly db: PrismaClient) {}

    async writeTotals(rows: readonly TotalRow[]): Promise<void> {
        await this.db.$executeRaw`
            INSERT INTO "MonitoringCounter" AS c ("period", "name", "series", "startsAt", "value")
            SELECT r."period", r."name", r."series", to_timestamp(r."startsAt" / 1000.0), r."value"
            FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
                AS r("period" text, "name" text, "series" uuid, "startsAt" bigint, "value" bigint)
            ON CONFLICT ("period", "name", "series", "startsAt") DO UPDATE SET "value" = EXCLUDED."value"
            WHERE c."value" < EXCLUDED."value"`;
    }

    /** The open incidents of these keys. Takes no lock. */
    async findOpen(keys: readonly string[]): Promise<Map<string, string>> {
        const rows = await this.db.$queryRaw<Array<{ id: string; openKey: string }>>`
            SELECT "id", "openKey" FROM "Incident" WHERE "openKey" = ANY(${keys}::text[])`;
        return new Map(rows.map(({ id, openKey }) => [openKey, id]));
    }

    /**
     * Creates incidents as long as there are places for new ones, and returns those
     * of all the keys that have one now.
     *
     * One process after the other: the lock is held until the end of the
     * transaction. The look at the places is a statement of its own, because with
     * READ COMMITTED each one sees what was committed before it began. In one
     * statement with the lock it would see the time before the wait. The keys are
     * looked for once more for the same reason.
     */
    async create(wanted: readonly WantedIncident[]): Promise<Map<string, string>> {
        const rows = await this.db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${NEW_INCIDENT_LOCK}::bigint)`;
            return tx.$queryRaw<Array<{ id: string; openKey: string }>>`
                WITH wanted AS (
                    SELECT * FROM jsonb_to_recordset(${JSON.stringify(wanted)}::jsonb) AS w(
                        "id" text, "key" text, "subsystem" text, "operation" text, "kind" text,
                        "openedAt" timestamptz, "lastSeenAt" timestamptz, "variants" jsonb, "codes" text[],
                        "codesDropped" boolean, "needsPlace" boolean)
                ),
                missing AS (
                    SELECT w.*, count(*) FILTER (WHERE w."needsPlace") OVER (ORDER BY w."openedAt", w."id") AS "place"
                    FROM wanted w
                    WHERE NOT EXISTS (SELECT 1 FROM "Incident" i WHERE i."openKey" = w."key")
                ),
                taken AS (
                    SELECT count(*) AS "places" FROM "Incident"
                    WHERE "createdAt" > clock_timestamp() - interval '24 hours' AND "operation" <> ${COMMON.operation}
                ),
                created AS (
                    INSERT INTO "Incident" (
                        "id", "openKey", "subsystem", "operation", "kind", "createdAt", "openedAt", "lastSeenAt",
                        "variants", "codes", "codesDropped")
                    SELECT m."id", m."key", m."subsystem", m."operation", m."kind", clock_timestamp(), m."openedAt", m."lastSeenAt",
                           m."variants", m."codes", m."codesDropped"
                    FROM missing m, taken t
                    WHERE NOT m."needsPlace" OR t."places" + m."place" <= ${NEW_INCIDENTS_A_DAY}
                    ON CONFLICT DO NOTHING
                    RETURNING "id", "openKey"
                )
                SELECT "id", "openKey" FROM created
                UNION ALL
                SELECT i."id", i."openKey" FROM "Incident" i JOIN wanted w ON i."openKey" = w."key"`;
        }, TRANSACTION);
        return new Map(rows.map(({ id, openKey }) => [openKey, id]));
    }

    /**
     * Joins what a process knows with what is stored. Returns the incidents that
     * took it: one that is closed takes nothing. The lists are made from the row that
     * is updated itself, so that two processes at once do not lose each other's part.
     *
     * A stack that is there already gets better or stays, in whatever order the writes
     * come: the earliest error gives the time and the version, and the places are those
     * that name more of the source. A process that starts anew, or meets a stack again
     * after an hour, knows only its own first error and perhaps no place yet.
     */
    async writeDetails(details: readonly IncidentDetails[]): Promise<Set<string>> {
        const rows = await this.db.$queryRaw<Array<{ id: string }>>`
            UPDATE "Incident" i
            SET "lastSeenAt"   = GREATEST(i."lastSeenAt", d."lastSeenAt"),
                "variants"     = CASE WHEN d."variants" = '[]' THEN i."variants" ELSE (
                    SELECT jsonb_agg(v."variant" ORDER BY v."n") FROM (
                        SELECT CASE WHEN new."variant" IS NULL THEN old."variant" ELSE
                            old."variant" - 'stackVersion' || jsonb_build_object(
                                'firstAt', first."firstAt", 'version', first."version",
                                'description', COALESCE(old."variant"->>'description', new."variant"->>'description'),
                                'query', COALESCE(old."variant"->>'query', new."variant"->>'query'),
                                'stack', best."stack"
                            ) || CASE WHEN best."version" = first."version" THEN '{}' ELSE jsonb_build_object('stackVersion', best."version") END
                        END AS "variant", old."n"
                        FROM jsonb_array_elements(i."variants") WITH ORDINALITY old("variant", "n")
                        LEFT JOIN jsonb_array_elements(d."variants") new("variant") ON new."variant"->>'id' = old."variant"->>'id'
                        CROSS JOIN LATERAL (
                            SELECT "one"->>'firstAt' AS "firstAt", "one"->>'version' AS "version"
                            FROM (VALUES (1, old."variant"), (2, new."variant")) two("order", "one") WHERE "one" IS NOT NULL
                            ORDER BY "one"->>'firstAt', "order" LIMIT 1
                        ) first
                        CROSS JOIN LATERAL (
                            SELECT "one"->'stack' AS "stack", COALESCE("one"->>'stackVersion', "one"->>'version') AS "version"
                            FROM (VALUES (1, old."variant"), (2, new."variant")) two("order", "one") WHERE "one" IS NOT NULL
                            ORDER BY (SELECT count(*) FROM jsonb_array_elements_text("one"->'stack') place WHERE place NOT LIKE '.next/%') DESC,
                                     jsonb_array_length("one"->'stack') DESC, "one"->>'firstAt', "order" LIMIT 1
                        ) best
                        UNION ALL
                        SELECT new."variant", jsonb_array_length(i."variants") + new."n"
                        FROM jsonb_array_elements(d."variants") WITH ORDINALITY new("variant", "n")
                        WHERE NOT i."variants" @> jsonb_build_array(jsonb_build_object('id', new."variant"->'id'))
                        ORDER BY 2 LIMIT ${VARIANTS}
                    ) v) END,
                "codes"        = ARRAY(
                    SELECT c."code" FROM (
                        SELECT "code", "isNew", "n" FROM (
                            SELECT "code", false AS "isNew", "n" FROM unnest(i."codes") WITH ORDINALITY old("code", "n") WHERE "code" <> ALL (d."codes")
                            UNION ALL
                            SELECT "code", true, "n" FROM unnest(d."codes") WITH ORDINALITY new("code", "n")
                        ) every ORDER BY "isNew" DESC, "n" DESC LIMIT ${CODES_KEPT}
                    ) c ORDER BY c."isNew", c."n"),
                "codesDropped" = i."codesDropped" OR d."codesDropped" OR ${CODES_KEPT} <
                    cardinality(d."codes") + (SELECT count(*) FROM unnest(i."codes") old("code") WHERE "code" <> ALL (d."codes"))
            FROM jsonb_to_recordset(${JSON.stringify(details)}::jsonb)
                    AS d("id" text, "lastSeenAt" timestamptz, "variants" jsonb, "codes" text[], "codesDropped" boolean)
            WHERE i."id" = d."id" AND i."openKey" IS NOT NULL
            RETURNING i."id"`;
        return new Set(rows.map(({ id }) => id));
    }

    /** Closes what has brought no error for 24 hours. That proves no correction, so nobody is told of it. */
    async closeSilent(): Promise<void> {
        await this.db.$executeRaw`
            UPDATE "Incident" SET "closedAt" = now(), "closedBecause" = 'no error for 24 hours', "openKey" = NULL
            WHERE "openKey" IS NOT NULL AND "lastSeenAt" < now() - interval '24 hours'`;
    }

    /** What is open, and what nobody has been told of, closed or not. Those with the most errors first. */
    async findToTell(): Promise<IncidentToTell[]> {
        return this.db.$queryRaw<IncidentToTell[]>`
            SELECT i."id", i."operation", i."kind", i."openedAt", i."lastSeenAt", i."noticeSentAt" AS "toldAt", i."openKey" IS NOT NULL AS "isOpen",
                   COALESCE((SELECT sum(c."value") FROM "MonitoringCounter" c WHERE c."period" = 'total' AND c."name" = i."id"), 0)::float8 AS "errors",
                   i."variants"->0->>'version' AS "version", i."variants"->0->>'description' AS "description",
                   (SELECT place FROM jsonb_array_elements_text(i."variants"->0->'stack') place WHERE place NOT LIKE '.next/%' LIMIT 1) AS "place"
            FROM "Incident" i
            WHERE i."openKey" IS NOT NULL OR i."noticeSentAt" IS NULL
            ORDER BY "errors" DESC, i."openedAt"
            LIMIT ${BATCH_ROWS}`;
    }

    /** Notes that a message told of them. */
    async markTold(ids: readonly string[]): Promise<void> {
        await this.db.$executeRaw`UPDATE "Incident" SET "noticeSentAt" = now() WHERE "id" = ANY(${ids}::text[])`;
    }

    /**
     * Works out what each finished day brought, from the hours. The days since this
     * was done last, and the `LATE_DAYS` before them once more. False when another
     * process is at it.
     *
     * When it was done last is told by the state of the database, which is written
     * right after it. The last day that has numbers does not tell it: when nothing ran
     * for three months, the days before that would be worked out again from what the
     * deletion has left of their hours.
     *
     * A value that has changed is replaced, also by a smaller one: a late hour takes from
     * the day after it. The others are not written again. One of two processes that come
     * right after each other can so write what it saw a moment before. The next day puts
     * that right.
     */
    async writeDays(): Promise<boolean> {
        const [{ had }] = await this.db.$queryRaw<Array<{ had: boolean }>>`
            WITH lock AS MATERIALIZED (SELECT pg_try_advisory_xact_lock(${DAYS_LOCK}::bigint) AS "had"),
            days AS (
                INSERT INTO "MonitoringCounter" AS d ("period", "name", "series", "startsAt", "value")
                SELECT 'day', "name", ${NO_SERIES}::uuid, date_trunc('day', "startsAt", 'UTC'), sum("increment")::bigint
                FROM (${HOURLY_INCREMENTS}) h
                WHERE (SELECT "had" FROM lock)
                  AND "startsAt" < date_trunc('day', now(), 'UTC')
                  AND "startsAt" >= COALESCE((
                        SELECT max("startsAt") - ${LATE_DAYS}::int * interval '1 day' FROM "MonitoringCounter"
                        WHERE "period" = 'day' AND "name" LIKE 'state.%'
                      ), '-infinity')
                GROUP BY "name", date_trunc('day', "startsAt", 'UTC')
                ON CONFLICT ("period", "name", "series", "startsAt") DO UPDATE SET "value" = EXCLUDED."value"
                WHERE d."value" <> EXCLUDED."value"
            )
            SELECT "had" FROM lock`;
        return had;
    }

    /**
     * The size of the database and of what is in it, once for each day: as it was when
     * the first process looked. Comes after `writeDays` and before any deletion,
     * because it is also the mark that the days before this one are worked out.
     */
    async writeState(): Promise<void> {
        await this.db.$executeRaw`
            INSERT INTO "MonitoringCounter" ("period", "name", "series", "startsAt", "value")
            SELECT 'day', s."name", ${NO_SERIES}::uuid, date_trunc('day', now(), 'UTC'), s."value"
            FROM (VALUES
                ('state.database_bytes', pg_database_size(current_database())),
                ('state.titles',         (SELECT count(*) FROM "MediaItem")),
                ('state.users',          (SELECT count(*) FROM "User")),
                ('state.active_users',   (SELECT count(DISTINCT "userId") FROM "UserSession"
                                          WHERE "lastActiveAt" >= (now() AT TIME ZONE 'UTC') - interval '1 day'))
            ) s("name", "value")
            ON CONFLICT DO NOTHING`;
    }

    /**
     * Deletes hours older than 90 days, a batch at a time. True when none is left.
     *
     * The last old row of a counter is where its next one is counted from, however
     * long it has not moved: without it the whole total would count again. So it
     * goes only when a later old row has taken its place, or when its process has
     * ended. A process that runs writes some row every hour.
     */
    async deleteOldHours(): Promise<boolean> {
        const deleted = await this.db.$executeRaw`
            DELETE FROM "MonitoringCounter" d
            USING (
                SELECT o."name", o."series", o."startsAt" FROM "MonitoringCounter" o
                WHERE o."period" = 'hour' AND o."startsAt" < now() - ${HOURS_KEPT_DAYS}::int * interval '1 day'
                  AND (
                    EXISTS (SELECT 1 FROM "MonitoringCounter" later
                            WHERE later."period" = 'hour' AND later."name" = o."name" AND later."series" = o."series"
                              AND later."startsAt" > o."startsAt" AND later."startsAt" < now() - ${HOURS_KEPT_DAYS}::int * interval '1 day')
                    OR o."series" NOT IN (SELECT young."series" FROM "MonitoringCounter" young
                            WHERE young."period" = 'hour' AND young."startsAt" >= now() - ${HOURS_KEPT_DAYS}::int * interval '1 day')
                  )
                ORDER BY o."startsAt"
                LIMIT ${BATCH_ROWS}
            ) o
            WHERE d."period" = 'hour' AND d."name" = o."name" AND d."series" = o."series" AND d."startsAt" = o."startsAt"`;
        return deleted < BATCH_ROWS;
    }

    /** Deletes days older than two years, a batch at a time. True when none is left. */
    async deleteOldDays(): Promise<boolean> {
        const deleted = await this.db.$executeRaw`
            DELETE FROM "MonitoringCounter" WHERE ("period", "name", "series", "startsAt") IN (
                SELECT "period", "name", "series", "startsAt" FROM "MonitoringCounter"
                WHERE "period" = 'day' AND "startsAt" < now() - interval '2 years'
                LIMIT ${BATCH_ROWS})`;
        return deleted < BATCH_ROWS;
    }

    /** Deletes the counts of the incidents that were closed 180 days ago, a batch at a time. True when none is left. */
    async deleteOldTotals(): Promise<boolean> {
        const deleted = await this.db.$executeRaw`
            DELETE FROM "MonitoringCounter" WHERE ("period", "name", "series", "startsAt") IN (
                SELECT c."period", c."name", c."series", c."startsAt" FROM "MonitoringCounter" c
                JOIN "Incident" i ON c."name" = i."id"
                WHERE c."period" = 'total' AND i."openKey" IS NULL AND i."closedAt" < now() - interval '180 days'
                LIMIT ${BATCH_ROWS})`;
        return deleted < BATCH_ROWS;
    }

    /** Deletes those incidents, once their counts are gone. */
    async deleteOldIncidents(): Promise<boolean> {
        const deleted = await this.db.$executeRaw`
            DELETE FROM "Incident" WHERE "id" IN (
                SELECT i."id" FROM "Incident" i
                WHERE i."openKey" IS NULL AND i."closedAt" < now() - interval '180 days'
                  AND NOT EXISTS (SELECT 1 FROM "MonitoringCounter" c WHERE c."period" = 'total' AND c."name" = i."id")
                LIMIT ${BATCH_ROWS})`;
        return deleted < BATCH_ROWS;
    }
}
