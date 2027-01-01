import { MAX_FRAMES } from "@/lib/error-details";
import { printableError } from "@/lib/log-error";
import type { Monitor, ReportedError } from "@/lib/monitoring";
import type { CounterName } from "@/lib/monitoring/counter-names";
import { Counters, type TotalRow } from "@/lib/monitoring/counters";
import { Incidents } from "@/lib/monitoring/incidents";
import { Repetitions } from "@/lib/monitoring/repetitions";
import { BATCH_ROWS, STATEMENTS, type MonitoringStore } from "@/lib/monitoring/store";
import { subsystemOf } from "@/lib/monitoring/subsystem";
import { stackText } from "@/lib/source-position";

/**
 * What one process collects, and when it is written. A call from the rest of the
 * app only changes the memory; a timer does all else, so no request waits for the
 * database or for a source map because of the monitoring.
 */

const MINUTE_MS     = 60 * 1000;
const FIRST_RUN_MS  = 1000;
/** A new incident does not wait for the minute, but it comes not more often than this. */
const NEW_EVERY_MS  = 10 * 1000;
const STOP_LIMIT_MS = 2000;

const STATEMENTS_A_MINUTE = 15;
/** What a new incident takes, with the details before it and the numbers after it. The work of the day leaves as much. */
const NEW_INCIDENTS_NEED = STATEMENTS.single + STATEMENTS.transaction + 2;
const DETAILS_IN_ONE = 50;
/** Prisma asks `SELECT 1` first on a connection that nobody has used for 15 s. It counts as well. */
const IDLE_MS = 10 * 1000;

// The database ends a statement after two seconds by itself. This is for one that
// does not answer at all.
const SINGLE_LIMIT_MS      = 3000;
const TRANSACTION_LIMIT_MS = 6000;

const CHORE_TRIES = 3;
/** The least time between two lines about a failure of the monitoring itself. */
const OWN_LINE_EVERY_MS = 10 * MINUTE_MS;

class NoStatementsLeft extends Error {}

/** One statement of the daily work. False when it is to be asked again. */
type Chore = { step: string; run: () => Promise<boolean> };

export class Collector implements Monitor {
    private readonly counters = new Counters();
    private readonly incidents: Incidents;
    private readonly repetitions = new Repetitions();
    private readonly tmdbErrors = new WeakSet<object>();

    private timer: ReturnType<typeof setInterval> | undefined;
    private soon: ReturnType<typeof setTimeout> | undefined;
    private lastNewAt = -Infinity;
    /** The writing under way. */
    private writing: Promise<void> | null = null;
    /** A query that we no longer wait for and that has not ended. No other is sent beside it. */
    private unanswered: Promise<unknown> | null = null;
    private sent: number[] = [];
    private lastEndedAt = -Infinity;
    private failingSince: number | null = null;
    private failureIsSaid = false;
    private lastSaidAt = -Infinity;
    /** From the stop signal on. The last writing comes later, when the requests in progress are over. */
    private isStopping = false;
    /** The last writing of the process, once it has been asked for. */
    private ending: Promise<void> | null = null;

    private choresOf = "";
    private chores: Chore[] = [];
    /** Of the step that is next, one after the other. */
    private choreFailures = 0;
    private choresArePutOff = false;

    constructor(private readonly store: MonitoringStore, version: string) {
        this.incidents = new Incidents(version);
    }

    start(): void {
        this.count("process.starts");
        this.soon = setTimeout(() => {
            this.soon = undefined;
            void this.write(() => this.writeAll());
        }, FIRST_RUN_MS);
        this.timer = setInterval(() => void this.minute(), MINUTE_MS);
        // The timers alone must not keep a process alive that wants to stop.
        this.soon.unref();
        this.timer.unref();
    }

    // ── what the app tells ───────────────────────────────────────────────────

    count(name: CounterName): void {
        this.counters.count(name);
    }

    line(text: string): boolean {
        return this.repetitions.mayWrite(text);
    }

    tmdbFailed(err: object): void {
        this.tmdbErrors.add(err);
    }

    error({ operation, kind, description, query, places, code, err }: ReportedError): boolean {
        const subsystem = subsystemOf(err, (one) => this.tmdbErrors.has(one));
        const stack = stackText(places, MAX_FRAMES);
        this.count(`errors.${subsystem}`);
        if (subsystem === "app" && this.incidents.record({ operation, kind, description, query, stackText: stack, code })) this.writeSoon();
        return this.repetitions.mayWrite(`${operation}: ${kind}`, stack);
    }

    // ── when it is written ───────────────────────────────────────────────────

    private async minute(): Promise<void> {
        try {
            this.count("process.minutes");
            this.writeSummaries();
            this.incidents.forgetSilent();
            await this.write(async () => {
                await this.writeAll();
                await this.doChores();
            });
        } catch (err) {
            this.noteFailure(err);
        }
    }

    private writeSummaries(): void {
        for (const line of this.repetitions.takeSummaries()) console.error(line);
    }

    /** A new incident is written at once when that is possible, and with the next minute when it is not. */
    private writeSoon(): void {
        if (this.soon !== undefined || this.failingSince !== null || this.isStopping) return;
        this.soon = setTimeout(() => {
            this.soon = undefined;
            this.lastNewAt = Date.now();
            if (this.writing === null && this.statementsLeft() >= NEW_INCIDENTS_NEED) void this.write(() => this.findPlaces().then(() => this.writeNewIncidents()));
        }, Math.max(0, this.lastNewAt + NEW_EVERY_MS - Date.now()));
        this.soon.unref();
    }

    /** One writing after the other. It never rejects: what failed stays in memory for the next one. */
    private write(work: () => Promise<void>): Promise<void> {
        const writing = (this.writing ?? Promise.resolve())
            // One whose turn comes after the stop signal is left to the last write.
            .then(() => this.isStopping ? undefined : work().then(() => this.noteSuccess()))
            .catch((err: unknown) => this.noteFailure(err))
            .finally(() => { if (this.writing === writing) this.writing = null; });
        this.writing = writing;
        return writing;
    }

    private async writeAll(isLast = false): Promise<void> {
        // The details first: they tell which incident has been closed, so that the
        // errors since the last minute go to a new one. The numbers last: every error
        // has its incident then. They do not wait for one that cannot be written.
        const problem = await this.findPlaces().then(() => this.writeDetails()).then(() => this.writeNewIncidents(isLast))
            .then(() => null, (err: unknown) => ({ err }));
        await this.writeTotals();
        // An incident that was found open meanwhile has the number of its errors, and
        // not yet the codes, the stack and the time of them. The next minute adds those,
        // and there is none after the last write.
        if (isLast) await this.writeDetails();
        if (problem) throw problem.err;
    }

    private async writeNewIncidents(isLast = false): Promise<void> {
        // Twice, because an error that got no place wants the common incident then.
        for (const round of [1, 2]) {
            const wanted = this.incidents.wanted();
            if (wanted.length === 0) return;
            // `create` finds an open one as well, at the price of its lock. The last write
            // needs the statement for the details.
            const looksFirst = !(isLast && round === 2);
            // One more is for the numbers, which come after them.
            if (this.statementsLeft() < this.wakingUp() + (looksFirst ? STATEMENTS.single : 0) + STATEMENTS.transaction + 1) throw new NoStatementsLeft();
            let missing = wanted;
            if (looksFirst) {
                const open = await this.ask(STATEMENTS.single, () => this.store.findOpen(wanted.map(({ key }) => key)));
                this.incidents.attach(wanted.filter(({ key }) => open.has(key)), open);
                missing = wanted.filter(({ key }) => !open.has(key));
            }
            if (missing.length > 0) this.incidents.attach(missing, await this.ask(STATEMENTS.transaction, () => this.store.create(missing)));
        }
    }

    /** As far as the time for reading source maps goes, with the other work of the process between two readings. */
    private async findPlaces(): Promise<void> {
        for (let turn = 0; turn < 5 && !this.incidents.findPlaces(); turn++) {
            await new Promise((resolve) => { setImmediate(resolve); });
        }
    }

    private async writeTotals(): Promise<void> {
        const rows: TotalRow[] = [...this.counters.rows(), ...this.incidents.rows()];
        for (let at = 0; at < rows.length; at += BATCH_ROWS) {
            const batch = rows.slice(at, at + BATCH_ROWS);
            await this.ask(STATEMENTS.single, () => this.store.writeTotals(batch));
            this.counters.written(batch);
            this.incidents.written(batch);
        }
    }

    private async writeDetails(): Promise<void> {
        const details = this.incidents.details();
        for (let at = 0; at < details.length; at += DETAILS_IN_ONE) {
            const batch = details.slice(at, at + DETAILS_IN_ONE);
            this.incidents.detailsWritten(batch, await this.ask(STATEMENTS.single, () => this.store.writeDetails(batch)));
        }
    }

    // ── once a day ───────────────────────────────────────────────────────────

    /**
     * The work of the day, as far as the statements of this minute go. The days, and the
     * state that marks them as done, come before the deletion of what they are made of.
     * A deletion goes on until its last batch, not more than one a minute.
     *
     * Each is a single statement: a minute that writes something, and the one before it,
     * leave no room for more beside a new incident.
     *
     * Its failures are its own: the numbers were written before it, so it never throws.
     */
    private async doChores(): Promise<void> {
        const today = new Date().toISOString().slice(0, 10);
        if (this.choresOf !== today) {
            this.choresOf = today;
            this.choreFailures = 0;
            this.chores = [
                { step: "the days", run: () => this.store.writeDays() },
                { step: "the state of the database", run: () => this.store.writeState().then(() => true) },
                { step: "the deletion of old hours", run: () => this.store.deleteOldHours() },
                { step: "the deletion of old days", run: () => this.store.deleteOldDays() },
                { step: "the deletion of old totals", run: () => this.store.deleteOldTotals() },
                { step: "the deletion of old incidents", run: () => this.store.deleteOldIncidents() },
            ];
        }
        while (this.chores.length > 0) {
            // The time after the signal is for the requests in progress and the last write.
            if (this.isStopping) return;
            const [{ step, run }] = this.chores;
            if (this.statementsLeft() < STATEMENTS.single + NEW_INCIDENTS_NEED) return;
            try {
                const isDone = await this.ask(STATEMENTS.single, run);
                this.choreFailures = 0;
                if (!isDone) return;
            } catch (err) {
                if (++this.choreFailures >= CHORE_TRIES) this.putOffChores(step, err);
                return;
            }
            this.chores.shift();
            if (this.chores.length === 0) this.noteChoresDone();
        }
    }

    /** What cannot be done is left until tomorrow, and so is what comes after it. */
    private putOffChores(step: string, err: unknown): void {
        this.chores = [];
        this.choresArePutOff = true;
        const reason = printableError(err).message;
        console.error(`[monitoring] the daily work is put off until the next day (UTC): "${step}" failed ${CHORE_TRIES} times in a row, the last time with ${reason}`);
    }

    private noteChoresDone(): void {
        if (!this.choresArePutOff) return;
        this.choresArePutOff = false;
        console.warn("[monitoring] the daily work is done again");
    }

    // ── one query at a time ──────────────────────────────────────────────────

    private statementsLeft(): number {
        this.sent = this.sent.filter((at) => at > Date.now() - MINUTE_MS);
        return STATEMENTS_A_MINUTE - this.sent.length;
    }

    /** The statement that Prisma puts before ours on a connection that was not used for a while. */
    private wakingUp(): 0 | 1 {
        return Date.now() - this.lastEndedAt >= IDLE_MS ? 1 : 0;
    }

    private async ask<T>(statements: number, work: () => Promise<T>): Promise<T> {
        if (this.unanswered !== null) throw new Error(`no answer from the database in ${SINGLE_LIMIT_MS} ms, to the query before this one`);
        const all = statements + this.wakingUp();
        if (this.statementsLeft() < all) throw new NoStatementsLeft();
        this.sent.push(...Array<number>(all).fill(Date.now()));

        const answer = work();
        const ended = answer.then(() => {}, () => {}).then(() => {
            this.lastEndedAt = Date.now();
            this.unanswered = null;
        });
        this.unanswered = ended;
        const limitMs = statements === STATEMENTS.single ? SINGLE_LIMIT_MS : TRANSACTION_LIMIT_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const result = await Promise.race([answer, new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`no answer from the database in ${limitMs} ms`)), limitMs);
            })]);
            await ended;
            return result;
        } finally {
            clearTimeout(timer);
        }
    }

    // One line when writing begins to fail and one when it works again. Such a
    // failure is no incident: the monitoring does not watch itself.

    private noteFailure(err: unknown): void {
        if (err instanceof NoStatementsLeft) return;
        const now = Date.now();
        this.failingSince ??= now;
        if (this.failureIsSaid || now - this.lastSaidAt < OWN_LINE_EVERY_MS) return;
        this.failureIsSaid = true;
        this.lastSaidAt = now;
        const reason = printableError(err).message;
        console.error(`[monitoring] what was collected cannot be written and stays in memory; it is tried again every minute: ${reason}`);
    }

    private noteSuccess(): void {
        const since = this.failingSince;
        this.failingSince = null;
        if (!this.failureIsSaid || since === null) return;
        this.failureIsSaid = false;
        const minutes = Math.max(1, Math.round((Date.now() - since) / MINUTE_MS));
        console.warn(`[monitoring] what was collected is written again, after ${minutes} min`);
    }

    // ── the end ──────────────────────────────────────────────────────────────

    /** What is under way goes on to its end, and nothing else begins before the last write. */
    beginStop(): void {
        this.isStopping = true;
        clearInterval(this.timer);
        clearTimeout(this.soon);
    }

    /** Writes what is left, once: whoever asks again gets the same. Nothing is written after it. */
    stop(): Promise<void> {
        this.beginStop();
        return (this.ending ??= this.writeLast());
    }

    /**
     * It is tried and not promised. What does not get into the database here is lost
     * with the process, and a line says that this can have happened.
     */
    private async writeLast(): Promise<void> {
        this.writeSummaries();
        const last = (this.writing ?? Promise.resolve()).then(() => {
            // It has the statements of a minute to itself: the last one can have used up
            // its own, and there is no next minute that an incident could wait for.
            this.sent = [];
            return this.writeAll(true);
        }).then(() => this.counters.areWritten && this.incidents.areWritten ? null : "not all of it was taken", (err: unknown) =>
            err instanceof NoStatementsLeft ? `${STATEMENTS_A_MINUTE} statements were not enough` : printableError(err).message);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<string>((resolve) => { timer = setTimeout(resolve, STOP_LIMIT_MS, `no end within ${STOP_LIMIT_MS / 1000} s`); });
        const problem = await Promise.race([last, limit]);
        clearTimeout(timer);
        if (problem === null) this.noteSuccess();
        else console.error(`[monitoring] the last write before the end was not completed (${problem}): what was collected since the one before it can be missing`);
    }
}
