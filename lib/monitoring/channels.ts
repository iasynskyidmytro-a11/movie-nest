import type { NoticeSettings } from "@/lib/env";
import { reasonOf } from "@/lib/error-details";

/**
 * The two services outside that hear from the app: Telegram gets the messages, and
 * Healthchecks.io two signals. What they say is decided in `lib/monitoring/notices.ts`.
 *
 * The token and the addresses are secrets and stand in the address of a request. So
 * nothing of an error gets out of here but its kind.
 */

const LIMIT_MS = 10_000;

/** null: the service has confirmed it. Otherwise why not, in words for the log. */
type Answer = Promise<string | null>;

/** A channel without its setting is null. */
export type Channels = {
    telegram:      ((text: string) => Answer) | null;
    heartbeat:     (() => Answer) | null;
    telegramCheck: ((isInOrder: boolean) => Answer) | null;
};

/** Never rejects. */
async function post(address: string, confirms: (answer: string) => boolean, body?: object): Answer {
    try {
        const answer = await fetch(address, {
            method:   "POST",
            ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
            cache:    "no-store",
            redirect: "error",
            signal:   AbortSignal.timeout(LIMIT_MS),
        });
        const text = await answer.text();
        if (!answer.ok) return `HTTP ${answer.status}`;
        return confirms(text) ? null : "an answer that does not confirm it";
    } catch (err) {
        return reasonOf(err);
    }
}

// Healthchecks.io answers with 200 for an address that it does not know, too.
const signal = (address: string) => post(address, (answer) => answer.trim() === "OK");

export function openChannels(settings: NoticeSettings): Channels {
    const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chat, HEALTHCHECKS_HEARTBEAT_URL: heartbeat, HEALTHCHECKS_TELEGRAM_URL: check } = settings;
    return {
        telegram: token && chat ? (text) => post(
            `https://api.telegram.org/bot${token}/sendMessage`,
            (answer) => (JSON.parse(answer) as { ok?: unknown } | null)?.ok === true,
            { chat_id: chat, text, link_preview_options: { is_disabled: true } },
        ) : null,
        heartbeat:     heartbeat ? () => signal(heartbeat) : null,
        telegramCheck: check ? (isInOrder) => signal(isInOrder ? check : `${check}/fail`) : null,
    };
}
