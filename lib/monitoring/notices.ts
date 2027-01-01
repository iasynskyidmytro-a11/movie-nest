import { reasonOf } from "@/lib/error-details";
import type { Channels } from "@/lib/monitoring/channels";
import type { CounterName } from "@/lib/monitoring/counter-names";
import { COMMON } from "@/lib/monitoring/incidents";

/**
 * What the owner is told, and when: docs/MONITORING.md, "The notices".
 *
 * There is no queue. An incident waits in the database until Telegram has confirmed a
 * message about it. Of a service the memory holds how it is and what was told last,
 * and where the two differ there is something to tell.
 *
 * A message goes to a service outside. It is made of fixed words of the code and of
 * what an incident or a line of the log may hold; `server-log-safety.test.ts` has the
 * list of the values.
 */

const MINUTE = 60 * 1000;
const DAY    = 24 * 60 * MINUTE;

const SIGNAL_EVERY_MINUTES  = 5;
const TELEGRAM_FAILS_AFTER  = 15 * MINUTE;
const LINES_IN_A_MESSAGE    = 10;
/** Telegram takes 4,096 characters, and refuses a longer message each time. */
const LONGEST_LINE          = 300;
/** The least time between two lines of the log that say of the same thing that it fails. */
const SAID_AGAIN_AFTER      = 10 * MINUTE;

/** An incident that is open, or that nobody has been told of. */
export type IncidentToTell = {
    id:          string;
    operation:   string;
    kind:        string;
    openedAt:    Date;
    lastSeenAt:  Date;
    /** When a message told of it last. */
    toldAt:      Date | null;
    isOpen:      boolean;
    errors:      number;
    // Of its first stack:
    version:     string | null;
    description: string | null;
    place:       string | null;
};

/** How a call of TMDb can fail. What is not here says nothing of TMDb: `refused` speaks of our request. */
const TMDB_FAILS: Partial<Record<CounterName, string>> = {
    "tmdb.ended.limited":       "TMDb takes no more requests for now (429)",
    "tmdb.ended.token_refused": "TMDb refuses the token",
    "tmdb.ended.server_error":  "TMDb has a failure of its own (5xx)",
    "tmdb.ended.timeout":       "timed out: no complete answer from TMDb",
    "tmdb.ended.no_answer":     "no connection to TMDb",
    "tmdb.ended.unreadable":    "an answer of TMDb cannot be read",
    "tmdb.ended.not_asked":     "TMDB_API_TOKEN is not set",
};

class Service {
    isDown = false;
    problem = "";
    since = 0;
    private endedAt = 0;
    private failures = 0;
    /** Since when it fails, as it was told last; null when it was told that it works, or nothing yet. */
    private toldSince: number | null = null;
    toldAt = 0;

    /** It is down after so many failures in a row, when so much time lies between the first and the last of them. */
    constructor(readonly name: string, private readonly failuresNeeded: number, private readonly timeNeeded: number) {}

    fails(problem: string): void {
        const now = Date.now();
        if (this.failures++ === 0) this.since = now;
        this.problem = problem;
        this.isDown ||= this.failures >= this.failuresNeeded && now - this.since >= this.timeNeeded;
    }

    works(): void {
        if (this.isDown) this.endedAt = Date.now();
        this.isDown = false;
        this.failures = 0;
    }

    get hasNews(): boolean {
        return this.isDown !== (this.toldSince !== null);
    }

    get lasted(): number {
        return this.endedAt - (this.toldSince ?? this.endedAt);
    }

    /** What is true now is told once the function that comes back is called: it can have changed by then. */
    telling(): (at: number) => void {
        const since = this.isDown ? this.since : null;
        return (at) => {
            this.toldSince = since;
            this.toldAt = at;
        };
    }
}

type Message = { text: string; services: Service[]; incidents: IncidentToTell[] };

// ── the words ────────────────────────────────────────────────────────────────

/** "01.01.2027 03:15 UTC" */
function stamp(at: Date | number): string {
    const [, year, month, day, time] = /^(\d+)-(\d+)-(\d+)T(\d+:\d+)/.exec(new Date(at).toISOString()) ?? [];
    return `${day}.${month}.${year} ${time} UTC`;
}

function duration(ms: number): string {
    const minutes = Math.max(1, Math.round(ms / MINUTE));
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** "commit <40 digits>" as the seven that Git shows; the number of a build as it is. */
const shortVersion = (version: string) => version.replace(/^commit (\w{7})\w*$/, "$1");

/** "lib/x.ts:218:14" without the column. */
const fileAndLine = (place: string) => place.replace(/(:\d+):\d+$/, "$1");

/** What is not known is left out. */
const fields = (all: ReadonlyArray<readonly [name: string, value: string | null]>) =>
    all.flatMap(([name, value]) => (value === null ? [] : [`${name}: ${value}`]));

const toText = (lines: readonly string[]) => ["Movie Nest Monitoring", "", ...lines]
    .map((line) => (line.length > LONGEST_LINE ? `${line.slice(0, LONGEST_LINE - 1)}…` : line)).join("\n");

function list(title: string, lines: readonly string[]): string {
    const others = lines.length - LINES_IN_A_MESSAGE;
    return toText([title, "", ...lines.slice(0, LINES_IN_A_MESSAGE), ...(others > 0 ? [`and ${others} more`] : []), "", "Details: npm run monitoring"]);
}

function aboutIncident({ id, operation, kind, openedAt, version, description, place }: IncidentToTell): string {
    // Each stack of the common one is another error.
    const isOne = operation !== COMMON.operation;
    return toText(["🔴 New incident", "", ...fields([
        ["Incident", id],
        ["Service", "Application"],
        ["Where", operation],
        ["Error", isOne && description !== null ? `${kind} - ${description}` : kind],
        ["File", isOne ? place && fileAndLine(place) : null],
        ["Version", version && shortVersion(version)],
        ["Time", stamp(openedAt)],
        ["Details", `npm run monitoring ${id}`],
    ])]);
}

const worksAgain = (name: string, lasted: number) => ["🟢 A service works again", "", ...fields([["Service", name], ["Lasted", duration(lasted)]])];

function aboutService({ name, isDown, since, problem, lasted }: Service, version: string): string {
    return toText(isDown
        ? ["🔴 A service fails", "", ...fields([["Service", name], ["Since", stamp(since)], ["Error", problem], ["Version", shortVersion(version)]])]
        : worksAgain(name, lasted));
}

const newsOfService = ({ name, isDown, since, problem, lasted }: Service) =>
    isDown ? `🔴 ${name} fails since ${stamp(since)}: ${problem}` : `🟢 ${name} works again after ${duration(lasted)}`;

// ── what is told ─────────────────────────────────────────────────────────────

export class Notices {
    private readonly database = new Service("PostgreSQL", 2, 0);
    private readonly tmdb     = new Service("TMDb", 3, 5 * MINUTE);
    private readonly mail     = new Service("Mail", 1, 0);
    /** As the database had them when it was last asked, those with the most errors first. */
    private incidents: readonly IncidentToTell[] = [];
    /** Of these Telegram has the message since then, and the database does not know it yet. */
    private readonly unmarked = new Map<string, Date>();

    private minutes = 0;
    private isSending = false;
    /** The first attempt that failed since Telegram took a message last. */
    private telegramFailsSince: number | null = null;
    private readonly failing = new Set<string>();
    private readonly saidAt = new Map<string, number>();

    constructor(private readonly version: string, private readonly channels: Channels) {}

    // ── how the services are ─────────────────────────────────────────────────

    count(name: CounterName): void {
        const problem = TMDB_FAILS[name];
        if (problem !== undefined) this.tmdb.fails(problem);
        else if (name === "tmdb.ended.ok" || name === "tmdb.ended.not_found") this.tmdb.works();
        else if (name === "mail.sent") this.mail.works();
    }

    mailFailed(problem: string): void {
        this.mail.fails(problem);
    }

    databaseFailed(err: unknown): void {
        this.database.fails(reasonOf(err));
    }

    databaseWorks(): void {
        this.database.works();
    }

    // ── the incidents ────────────────────────────────────────────────────────

    /** Without Telegram nobody needs to know them. */
    get wantsIncidents(): boolean {
        return this.channels.telegram !== null;
    }

    setIncidents(incidents: readonly IncidentToTell[]): void {
        this.incidents = incidents.map((one) => ({ ...one, toldAt: this.unmarked.get(one.id) ?? one.toldAt }));
    }

    /** What the database has to be told of, until `marked` says that it knows. */
    get toMark(): string[] {
        return [...this.unmarked.keys()];
    }

    marked(ids: readonly string[]): void {
        for (const id of ids) this.unmarked.delete(id);
    }

    // ── sending ──────────────────────────────────────────────────────────────

    /** Called once a minute. The first signal comes after five of them: a server that falls over all the time gives none. */
    signal(): void {
        if (++this.minutes % SIGNAL_EVERY_MINUTES !== 0) return;
        const { heartbeat, telegram, telegramCheck } = this.channels;
        void heartbeat?.().then((problem) => this.say("the signal \"Heartbeat\" to Healthchecks.io", problem));
        const since = this.telegramFailsSince;
        if (telegram === null || (since !== null && Date.now() - since < TELEGRAM_FAILS_AFTER)) return;
        void telegramCheck?.(since === null).then((problem) => this.say("the signal \"Telegram delivery\" to Healthchecks.io", problem));
    }

    /** Sends one message when there is something to tell. Never rejects. What fails is tried again with the next call, in the words that are true then. */
    async send(): Promise<void> {
        const { telegram } = this.channels;
        if (telegram === null || this.isSending) return;
        this.isSending = true;
        const startedAt = Date.now();
        let problem: string | null;
        try {
            const message = this.next() ?? this.recovery();
            if (message === null) return;
            const told = message.services.map((service) => service.telling());
            problem = await telegram(message.text);
            if (problem === null) this.noteTold(told, message.incidents);
        } catch (err) {
            // A mistake in here. It counts as a message that did not arrive, so that the mail of Healthchecks.io tells of it.
            problem = reasonOf(err);
        } finally {
            this.isSending = false;
        }
        this.telegramFailsSince = problem === null ? null : this.telegramFailsSince ?? startedAt;
        this.say("the sending to Telegram", problem);
    }

    /** One line when something begins to fail and one when it works again, also for what fails every other time. */
    say(what: string, problem: string | null): void {
        const now = Date.now();
        if (problem === null) {
            if (this.failing.delete(what)) console.warn(`[monitoring] ${what} works again`);
        } else if (!this.failing.has(what) && now - (this.saidAt.get(what) ?? -Infinity) >= SAID_AGAIN_AFTER) {
            this.failing.add(what);
            this.saidAt.set(what, now);
            console.error(`[monitoring] ${what} fails and is tried again: ${problem}`);
        }
    }

    private noteTold(services: ReadonlyArray<(at: number) => void>, incidents: readonly IncidentToTell[]): void {
        const now = new Date();
        for (const tell of services) tell(now.getTime());
        for (const { id } of incidents) this.unmarked.set(id, now);
        this.setIncidents(this.incidents);
    }

    private next(): Message | null {
        const all = [this.database, this.tmdb, this.mail];
        const services = all.filter(({ hasNews }) => hasNews);
        const incidents = this.incidents.filter(({ toldAt }) => toldAt === null);
        const count = services.length + incidents.length;
        if (count === 0) return this.reminder(all.filter(({ isDown }) => isDown));
        const text = count > 1
            ? list(`News: ${count}`, [...services.map(newsOfService), ...incidents.map(({ id, operation, kind }) => `🔴 ${id}: ${operation}, ${kind}`)])
            : services.length > 0 ? aboutService(services[0], this.version) : aboutIncident(incidents[0]);
        return { text, services, incidents };
    }

    /**
     * After a message that was not taken, when nothing waits any more: that Telegram takes
     * messages again is known only once it has taken one.
     */
    private recovery(): Message | null {
        if (this.telegramFailsSince === null) return null;
        return { text: toText(worksAgain("Telegram delivery", Date.now() - this.telegramFailsSince)), services: [], incidents: [] };
    }

    /**
     * Everything that is open, when one of it was in no message for 24 hours. An incident
     * without an error in that time does not count: it is about to be closed, and one error
     * that came once would bring a reminder otherwise.
     */
    private reminder(services: Service[]): Message | null {
        const since = Date.now() - DAY;
        const incidents = this.incidents.filter(({ isOpen, lastSeenAt }) => isOpen && lastSeenAt.getTime() > since);
        if (![...services, ...incidents].some(({ toldAt }) => Number(toldAt) <= since)) return null;
        return {
            text: list(`🟠 Still open: ${services.length + incidents.length}`, [
                ...services.map((service) => `${service.name}, since ${stamp(service.since)}`),
                ...incidents.map(({ id, operation, errors }) => `${id}: ${operation}, errors: ${errors}`),
            ]),
            services, incidents,
        };
    }
}
