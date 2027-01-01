import { createHash, randomBytes, randomUUID } from "node:crypto";
import { MAX_FRAMES } from "@/lib/error-details";
import type { TotalRow } from "@/lib/monitoring/counters";
import { ownCopy } from "@/lib/own-copy";
import { placesOfText, sourcePositions } from "@/lib/source-position";

/**
 * The errors of the code that one process has met, by what failed and how: the
 * details once, the repetitions as a number. Every error is a part of exactly one
 * running total, whatever is put together or left out here.
 */

const GROUPS_KEPT  = 200;
const WAITING_KEPT = 50;
export const VARIANTS   = 5;
export const CODES_KEPT = 50;
/** How long a group that got no incident of its own waits before it asks again. */
const NO_PLACE_MS = 60 * 60 * 1000;
/** After this time without an error a group is forgotten, once all of it is written. */
const SILENCE_MS  = 60 * 60 * 1000;

/** The incident of all that got none of its own. */
export const COMMON = { subsystem: "app", operation: "many different errors", kind: "various" } as const;

export type AppError = {
    operation:   string;
    kind:        string;
    description: string | null;
    query:       string | null;
    /** `stackText` of the error. */
    stackText:   string;
    code:        string | null;
};

/** One stack of an incident, as it is stored. */
export type StoredVariant = {
    id:          string;
    /** The version that the first error with this stack came from, and the time of that error. */
    version:     string;
    firstAt:     string;
    /** Only when the places were found by another version than `version`: its lines can differ. */
    stackVersion?: string;
    /** In the common incident alone, where each variant is another error. */
    operation?:  string;
    kind?:       string;
    description: string | null;
    query:       string | null;
    stack:       string[];
};

type Variant = {
    /** Replaced as a whole when its places are found, never changed. */
    stored:   StoredVariant;
    readonly stackText: string;
    /** False while a place is still one in the build because the time for reading source maps was used up. */
    complete: boolean;
    sent:     boolean;
};

/** What an incident needs to be created. */
export type WantedIncident = {
    id:           string;
    key:          string;
    subsystem:    string;
    operation:    string;
    kind:         string;
    openedAt:     string;
    lastSeenAt:   string;
    variants:     StoredVariant[];
    codes:        string[];
    codesDropped: boolean;
    /** The common one is created whatever the number of new incidents. */
    needsPlace:   boolean;
};

export type IncidentDetails = Pick<WantedIncident, "id" | "lastSeenAt" | "variants" | "codes" | "codesDropped">;

// Without the letters that are taken for digits.
const ID_LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const newIncidentId = () => `INC-${[...randomBytes(8)].map((byte) => ID_LETTERS[byte % 32]).join("")}`;

/** The words of a group. A line break stands in none of them. */
const keyOf = ({ subsystem, operation, kind }: { subsystem: string; operation: string; kind: string }) =>
    [subsystem, operation, kind].join("\n");

class Group {
    readonly key: string;
    /** Its running total. A group that enters the memory anew counts under a new name, or it would write over the total it had before. */
    series = randomUUID();
    count = 0;
    /** The incident in the database that the total belongs to. Until it is known the errors belong to nothing. */
    incident: string | null = null;
    /** Until this time its errors go to the common incident. */
    sharesUntil = 0;
    lastAt = 0;
    /** The highest total that was sent. Whether it arrived is not always known. */
    private countSent = 0;
    private countWritten = 0;
    /** The time of the first error that no total was sent for. */
    private firstAt = 0;
    private lastAtWritten = 0;
    private variants: Variant[] = [];
    private readonly codes = new Set<string>();
    private codesDropped = false;

    constructor(private readonly what: { subsystem: string; operation: string; kind: string }, private readonly isCommon = false) {
        this.key = keyOf(what);
    }

    add(error: AppError, version: string): void {
        const now = Date.now();
        if (this.count === this.countSent) this.firstAt = now;
        this.count++;
        this.lastAt = now;
        this.addVariant(error, version, now);
        if (error.code !== null) this.addCode(error.code);
    }

    private addVariant({ operation, kind, description, query, stackText }: AppError, version: string, now: number): void {
        const isKnown = this.variants.some((variant) =>
            variant.stackText === stackText && (!this.isCommon || (variant.stored.operation === operation && variant.stored.kind === kind)));
        if (isKnown || this.variants.length >= VARIANTS) return;
        this.variants.push({
            stored: {
                id:      createHash("sha256").update([operation, kind, stackText].join("\n")).digest("hex").slice(0, 16),
                version,
                firstAt: new Date(now).toISOString(),
                ...(this.isCommon && { operation, kind }),
                description,
                query:   query && ownCopy(query),
                stack:   [],
            },
            stackText,
            complete:  false,
            sent:      false,
        });
    }

    private addCode(code: string): void {
        this.codes.delete(code);
        this.codes.add(code);
        if (this.codes.size <= CODES_KEPT) return;
        this.codes.delete(this.codes.values().next().value!);
        this.codesDropped = true;
    }

    /**
     * Looks up the places that are not known yet. Without `timeIsLeft` only a stack
     * that was never looked at gets the places in the build. Returns whether time is
     * left still.
     */
    findPlaces(timeIsLeft: boolean): boolean {
        for (const variant of this.variants) {
            const hasPlaces = variant.stored.stack.length > 0;
            if (variant.complete || (hasPlaces && !timeIsLeft)) continue;
            const { stack, complete } = sourcePositions(placesOfText(variant.stackText), MAX_FRAMES);
            variant.complete = complete;
            timeIsLeft &&= complete;
            if (hasPlaces && !complete) continue;
            variant.stored = { ...variant.stored, stack };
            variant.sent = false;
        }
        return timeIsLeft;
    }

    get isWaiting(): boolean {
        return this.incident === null && this.count > 0 && this.sharesUntil === 0;
    }

    get isAllWritten(): boolean {
        return this.countWritten === this.count && this.lastAtWritten === this.lastAt && this.codes.size === 0 && this.variants.every(({ sent }) => sent);
    }

    /** Whether nothing of it would be lost with the process. One without errors can have codes of an incident that was closed. */
    get isSafe(): boolean {
        return this.count === 0 ? this.codes.size === 0 : this.incident !== null && this.isAllWritten;
    }

    /** With a new id each time: the one that comes back was created by this very request, with all that stands here. */
    wanted(): WantedIncident {
        return { ...this.details(newIncidentId()), key: this.key, ...this.what, openedAt: new Date(this.firstAt).toISOString(), needsPlace: !this.isCommon };
    }

    details(id: string): IncidentDetails {
        return {
            id,
            lastSeenAt: new Date(this.lastAt).toISOString(),
            variants:   this.variants.filter(({ sent }) => !sent).map(({ stored }) => stored),
            codes:      [...this.codes],
            codesDropped: this.codesDropped,
        };
    }

    row(): TotalRow | null {
        if (this.incident === null || this.countWritten === this.count) return null;
        this.countSent = this.count;
        return { period: "total", name: this.incident, series: this.series, startsAt: 0, value: this.count };
    }

    rowWritten(value: number): void {
        this.countWritten = Math.max(this.countWritten, value);
    }

    detailsWritten({ lastSeenAt, variants, codes }: IncidentDetails): void {
        this.lastAtWritten = Date.parse(lastSeenAt);
        for (const code of codes) this.codes.delete(code);
        this.codesDropped = false;
        // One whose places were found meanwhile is another object, and is still to be written.
        for (const variant of this.variants) if (variants.includes(variant.stored)) variant.sent = true;
    }

    /**
     * The errors since the last total that was sent begin a new one, for another
     * incident. Returns that last one when it is not known to have arrived: it
     * belongs to the incident that is left.
     */
    leaveIncident(): TotalRow | null {
        const { incident, series, countSent, countWritten } = this;
        this.startAnew(this.count - countSent);
        if (this.count === 0) this.variants = [];
        for (const variant of this.variants) variant.sent = false;
        return incident === null || countSent === countWritten ? null : { period: "total", name: incident, series, startsAt: 0, value: countSent };
    }

    /** Hands all of it to `common`, which has the errors from now on. */
    shareWith(common: Group): void {
        const { operation, kind } = this.what;
        common.firstAt = common.count === common.countSent ? this.firstAt : Math.min(common.firstAt, this.firstAt);
        common.count += this.count;
        common.lastAt = Math.max(common.lastAt, this.lastAt);
        for (const { stored, ...variant } of this.variants) {
            if (common.variants.length >= VARIANTS) break;
            // It took these errors before, in an hour in which the group did not ask.
            if (common.variants.some((one) => one.stored.id === stored.id)) continue;
            common.variants.push({ ...variant, stored: { ...stored, operation, kind }, sent: false });
        }
        for (const code of this.codes) common.addCode(code);
        common.codesDropped ||= this.codesDropped;
        this.startAnew(0);
        this.variants = [];
        this.codes.clear();
        this.codesDropped = false;
        this.sharesUntil = Date.now() + NO_PLACE_MS;
    }

    private startAnew(count: number): void {
        this.series = randomUUID();
        this.count = count;
        this.countSent = 0;
        this.countWritten = 0;
        this.incident = null;
    }
}

export class Incidents {
    private readonly groups = new Map<string, Group>();
    private readonly common = new Group(COMMON, true);
    /** Totals of incidents that were left. */
    private owed: TotalRow[] = [];

    constructor(private readonly version: string) {}

    /** Returns whether an incident has to be asked for because of it. */
    record(error: AppError): boolean {
        const now = Date.now();
        const what = { subsystem: "app", operation: error.operation, kind: error.kind };
        let group = this.groups.get(keyOf(what));
        if (group === undefined && this.groups.size < GROUPS_KEPT) {
            group = new Group(what);
            if (this.waiting().length >= WAITING_KEPT) group.sharesUntil = now + NO_PLACE_MS;
            this.groups.set(group.key, group);
        } else if (group && group.sharesUntil !== 0 && now >= group.sharesUntil && this.waiting().length < WAITING_KEPT) {
            group.sharesUntil = 0;
        }
        if (group) group.lastAt = now;

        const taker = group?.sharesUntil === 0 ? group : this.common;
        taker.add(error, this.version);
        return taker.isWaiting;
    }

    private waiting(): Group[] {
        return [...this.groups.values()].filter((group) => group.isWaiting);
    }

    private all(): Group[] {
        return [...this.groups.values(), this.common];
    }

    /** False when places are left that the time for reading was too short for. */
    findPlaces(): boolean {
        return this.all().reduce((timeIsLeft, group) => group.findPlaces(timeIsLeft), true);
    }

    wanted(): WantedIncident[] {
        return [...this.waiting(), ...(this.common.isWaiting ? [this.common] : [])].map((group) => group.wanted());
    }

    /** What the database said to `wanted`: the incident for each key that has one. The others go to the common incident. */
    attach(asked: readonly WantedIncident[], incidents: ReadonlyMap<string, string>): void {
        for (const one of asked) {
            const group = one.needsPlace ? this.groups.get(one.key) : this.common;
            if (!group?.isWaiting) continue;
            const id = incidents.get(one.key);
            if (id === undefined) {
                if (one.needsPlace) group.shareWith(this.common);
                continue;
            }
            group.incident = id;
            if (id === one.id) group.detailsWritten(one);
        }
    }

    rows(): TotalRow[] {
        return [...this.owed, ...this.all().map((group) => group.row()).filter((row) => row !== null)];
    }

    written(rows: readonly TotalRow[]): void {
        this.owed = this.owed.filter((row) => !rows.includes(row));
        const bySeries = new Map<string, Group>(this.all().map((group) => [group.series, group]));
        for (const { period, series, value } of rows) if (period === "total") bySeries.get(series)?.rowWritten(value);
    }

    get areWritten(): boolean {
        return this.owed.length === 0 && this.all().every((group) => group.isSafe);
    }

    details(): IncidentDetails[] {
        return this.all().flatMap((group) => group.incident === null || group.isAllWritten ? [] : [group.details(group.incident)]);
    }

    /** `open`: the incidents that took them. One that is missing there has been closed: what comes next belongs to another. */
    detailsWritten(sent: readonly IncidentDetails[], open: ReadonlySet<string>): void {
        for (const details of sent) {
            const group = this.all().find(({ incident }) => incident === details.id);
            if (open.has(details.id)) {
                group?.detailsWritten(details);
            } else {
                const owed = group?.leaveIncident();
                if (owed) this.owed.push(owed);
            }
        }
    }

    forgetSilent(): void {
        const now = Date.now();
        for (const [key, group] of this.groups) {
            const hasNothing = group.count === 0 || (group.incident !== null && group.isAllWritten);
            if (hasNothing && now - group.lastAt >= SILENCE_MS) this.groups.delete(key);
        }
    }
}
