/**
 * Which lines of the log are written. A failure that repeats itself would fill
 * the log, and the host drops lines when there are too many. So the first lines
 * about the same thing are written in full, and then, once a minute, how many
 * more there were.
 */

const FULL_LINES = 3;
const STACKS     = 5;
const GROUPS     = 200;
/** After this time without a line a failure is told anew. */
const SILENCE_MS = 60 * 60 * 1000;

type Group = { written: number; stacks: string[]; held: number; lastAt: number };

const newGroup = (): Group => ({ written: 0, stacks: [], held: 0, lastAt: 0 });
const isSilent = (group: Group, now: number) => group.held === 0 && now - group.lastAt >= SILENCE_MS;

export class Repetitions {
    private readonly groups = new Map<string, Group>();
    /** For what comes when there are as many groups as are kept. */
    private rest = newGroup();

    /** `text`: what the line is about, without what changes from one to the next. A new `stack` is worth a line as well. */
    mayWrite(text: string, stack = ""): boolean {
        const now = Date.now();
        let group = this.groups.get(text);
        if (group === undefined || isSilent(group, now)) {
            const isKept = group !== undefined || this.groups.size < GROUPS;
            group = isKept ? newGroup() : this.rest;
            if (isKept) this.groups.set(text, group);
        }
        group.lastAt = now;

        const isNewStack = group.stacks.length < STACKS && !group.stacks.includes(stack);
        if (isNewStack) group.stacks.push(stack);
        if (isNewStack || group.written < FULL_LINES) {
            group.written++;
            return true;
        }
        group.held++;
        return false;
    }

    /** One line for each group that has held lines back since the last call. */
    takeSummaries(): string[] {
        const now = Date.now();
        const lines: string[] = [];
        for (const [text, group] of [...this.groups, [`[monitoring] more than ${GROUPS} different failures`, this.rest] as const]) {
            if (group.held > 0) lines.push(`${text} - ${group.held} more since the last line about it`);
            group.held = 0;
            if (isSilent(group, now)) {
                this.groups.delete(text);
                if (group === this.rest) this.rest = newGroup();
            }
        }
        return lines;
    }
}
