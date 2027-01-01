/**
 * Centralized environment validation.
 * Import this module to trigger validation.
 * Module-level code runs once per process (Node.js) or per cold start (Edge).
 */

import { SettingError } from "@/lib/setting-error";

const isProd = process.env.NODE_ENV === "production";

function required(name: string): string {
    const val = process.env[name];
    if (!val) throw new SettingError(`[env] Missing required env var: ${name}`);
    return val;
}

function requiredInProd(name: string): string | undefined {
    const val = process.env[name];
    if (!val && isProd) {
        throw new SettingError(`[env] Missing required env var in production: ${name}`);
    }
    if (!val) {
        console.warn(`[env] Warning: ${name} is not set (required in production)`);
    }
    return val || undefined;
}

// ── Always required ────────────────────────────────────────────────────────
export const DATABASE_URL    = required("DATABASE_URL");
export const NEXTAUTH_SECRET = required("NEXTAUTH_SECRET");

// ── Optional: bypass-pooler URL for `prisma migrate` (Supabase / Neon / PgBouncer) ─
// "Optional" only for the running app. prisma/schema.prisma declares
// `directUrl = env("DIRECT_URL")`, so every Prisma CLI command (migrate,
// validate - and therefore `npm run build`) fails when it is unset or
// empty. Locally it equals DATABASE_URL.
export const DIRECT_URL: string | undefined = process.env.DIRECT_URL || undefined;

// ── Required in production ─────────────────────────────────────────────────
export const NEXTAUTH_URL          = requiredInProd("NEXTAUTH_URL");
export const GOOGLE_CLIENT_ID      = requiredInProd("GOOGLE_CLIENT_ID");
export const GOOGLE_CLIENT_SECRET  = requiredInProd("GOOGLE_CLIENT_SECRET");
export const NEXT_PUBLIC_APP_URL   = requiredInProd("NEXT_PUBLIC_APP_URL");

// ── SMTP (required in production - sign-in codes + account-deletion link) ──
export const SMTP_HOST  = requiredInProd("SMTP_HOST");
export const SMTP_PORT  = requiredInProd("SMTP_PORT");
export const SMTP_USER  = requiredInProd("SMTP_USER");
export const SMTP_PASS  = requiredInProd("SMTP_PASS");
export const FROM_EMAIL = requiredInProd("FROM_EMAIL");

// ── Images of the pages before sign-in (optional, in production too) ───────
// Where TMDB keeps them, one line for each: lib/landing-images.ts. Without it
// those pages have no posters and work; the log says so when the server starts.
export const LANDING_IMAGES = process.env.LANDING_IMAGES ?? "";
// The same for the User Guide: lib/guide-images.ts.
export const GUIDE_IMAGES = process.env.GUIDE_IMAGES ?? "";

// ── The version that runs (optional, in production too) ────────────────────
/**
 * The commit that `APP_COMMIT` names: undefined when it is not set, null when it
 * is no id of a commit. A wrong one stops nothing: it only says which code runs
 * (`lib/app-version.ts`), and the log says that it was left out.
 */
export function appCommit(env: Record<string, string | undefined> = process.env): string | null | undefined {
    const raw = env.APP_COMMIT?.trim();
    if (!raw) return undefined;
    return /^[0-9a-f]{7,40}$/i.test(raw) ? raw.toLowerCase() : null;
}

// ── Rate limiter ───────────────────────────────────────────────────────────
//
// Read by a function, NOT at import: `next build` loads this file (with
// every route module) with NODE_ENV=production, and a build must depend
// neither on the settings of the server that runs later nor on a database.
// `rateLimitConfig()` runs at server start (`instrumentation.ts`) and on the
// limiter's first use.
//
// A wrong setting (Next.js 16.5.3): the start hook fails, "Failed to prepare
// server ... [env] ..." is logged at once, naming the variable, and EVERY
// request then gets a bare 500. The process keeps running, so a platform
// must notice the 500s (a health check); no crash tells it.
//
//  - RATE_LIMIT_STORE
//      production:      must be "postgres" - the one store whose counters
//                       all instances share and a restart does not lose.
//                       Nothing is chosen silently.
//      everywhere else: "memory" when unset (this process only: development
//                       and tests), or "postgres".
//  - RATE_LIMIT_KEY_SECRET - the HMAC key under which the limiter stores its
//      keys (no address or IP is kept as it is). Required with "postgres"
//      (so always in production), at least 32 characters, not the value of
//      NEXTAUTH_SECRET; optional with "memory" (each process makes up its
//      own). The SAME on every instance; changing it resets every counter.
//
// Messages name the variable and never repeat its value (`SettingError`).

export type RateLimitStoreName = "memory" | "postgres";

export type RateLimitConfig = {
    store:     RateLimitStoreName;
    /** null: no secret configured - the limiter makes one up for this process. */
    keySecret: string | null;
};

export const RATE_LIMIT_KEY_SECRET_MIN_LENGTH = 32;

const STORE_NAMES: readonly string[] = ["memory", "postgres"];

export function readRateLimitConfig(
    env: Record<string, string | undefined> = process.env,
): RateLimitConfig {
    const production = env.NODE_ENV === "production";
    const raw        = env.RATE_LIMIT_STORE?.trim() || undefined;

    if (production && raw !== "postgres") {
        throw new SettingError(
            `[env] RATE_LIMIT_STORE must be "postgres" in production (${
                raw === undefined ? "it is not set" : "it has another value"
            }). The limits are then shared by all instances and survive a restart.`,
        );
    }
    if (raw !== undefined && !STORE_NAMES.includes(raw)) {
        throw new SettingError('[env] Invalid RATE_LIMIT_STORE. Allowed values: "memory", "postgres".');
    }
    const store = (raw ?? "memory") as RateLimitStoreName;

    const secret = env.RATE_LIMIT_KEY_SECRET || undefined;
    if (store === "postgres" && secret === undefined) {
        throw new SettingError(
            "[env] Missing required env var: RATE_LIMIT_KEY_SECRET (required when RATE_LIMIT_STORE=postgres)",
        );
    }
    if (secret !== undefined) {
        if (secret.length < RATE_LIMIT_KEY_SECRET_MIN_LENGTH) {
            throw new SettingError(
                `[env] RATE_LIMIT_KEY_SECRET is too short: at least ${RATE_LIMIT_KEY_SECRET_MIN_LENGTH} characters are required`,
            );
        }
        if (secret === env.NEXTAUTH_SECRET) {
            throw new SettingError("[env] RATE_LIMIT_KEY_SECRET must not be the same value as NEXTAUTH_SECRET");
        }
    }

    return { store, keySecret: secret ?? null };
}

let rateLimitConfigRead: RateLimitConfig | undefined;

/** The limiter's settings, read and checked once per process. Throws on a wrong setting. */
export function rateLimitConfig(): RateLimitConfig {
    return (rateLimitConfigRead ??= readRateLimitConfig());
}

// ── Limit on emails for the whole site (lib/mail-budget.ts) ────────────────
//
// Read by a function and checked at server start, for the same reasons as the
// limiter's settings.
//
//  - MAIL_DAILY_LIMIT - how many emails the site sends in 24 hours, a whole
//      number; 0 stops all mail. Required in production, where the number
//      depends on the mail provider and nothing is assumed. How it is chosen:
//      `.env.example`.

const MAIL_DAILY_LIMIT_OUTSIDE_PRODUCTION = 100;

export function readMailDailyLimit(
    env: Record<string, string | undefined> = process.env,
): number {
    // An empty value is a missing one, not the 0 that stops all mail.
    const raw = env.MAIL_DAILY_LIMIT?.trim() || undefined;
    if (raw === undefined) {
        if (env.NODE_ENV === "production") {
            throw new SettingError("[env] Missing required env var in production: MAIL_DAILY_LIMIT (emails in 24 hours; 0 stops all mail)");
        }
        return MAIL_DAILY_LIMIT_OUTSIDE_PRODUCTION;
    }
    if (!/^\d{1,6}$/.test(raw)) {
        throw new SettingError("[env] Invalid MAIL_DAILY_LIMIT. A whole number from 0 to 999999 is expected.");
    }
    return Number(raw);
}

let mailDailyLimitRead: number | undefined;

/** The limit on emails, read and checked once per process. Throws on a wrong setting. */
export function mailDailyLimit(): number {
    return (mailDailyLimitRead ??= readMailDailyLimit());
}

// ── Notices of the monitoring (lib/monitoring/channels.ts) ─────────────────
//
// Optional, in production too: a missing or wrong one switches its channel off
// and stops nothing, and the log names it when the server starts.
//
//  - TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID - the bot that tells of a failure, and
//      the chat it writes to.
//  - HEALTHCHECKS_HEARTBEAT_URL, HEALTHCHECKS_TELEGRAM_URL - the addresses of the
//      two checks at Healthchecks.io.
//
// All are handled as secrets: with the token one can write as the bot, and with an
// address give the signal that all is well.

const CHECK_URL = /^https:\/\/[\w.-]+(?:\/[\w-]+)+$/;
const NOTICE_SETTINGS = {
    TELEGRAM_BOT_TOKEN:         /^\d+:[\w-]+$/,
    TELEGRAM_CHAT_ID:           /^(?:-?\d+|@\w+)$/,
    HEALTHCHECKS_HEARTBEAT_URL: CHECK_URL,
    HEALTHCHECKS_TELEGRAM_URL:  CHECK_URL,
};

/** null: not set, or not in the form of one. */
export type NoticeSettings = Record<keyof typeof NOTICE_SETTINGS, string | null>;

export function readNoticeSettings(env: Record<string, string | undefined> = process.env): NoticeSettings {
    return Object.fromEntries(Object.entries(NOTICE_SETTINGS).map(([name, form]) => {
        const value = env[name]?.trim() ?? "";
        return [name, form.test(value) ? value : null];
    })) as NoticeSettings;
}

// ── Client address (lib/client-ip.ts) ──────────────────────────────────────
//
// Whose word about the caller's network address is believed. Read by a
// function for the same reason as the limiter's settings; checked at server
// start (`instrumentation.ts`). `server.js` knows the connection's address;
// what it means depends on what stands in front of the app:
//
//  - CLIENT_IP_TRUST=none (the default outside production)
//      Nothing: the connection IS the client. No address header is read.
//  - CLIENT_IP_TRUST=proxy-address
//      A reverse proxy with a fixed address.
//      TRUSTED_PROXY_ADDRESSES - its addresses or CIDR blocks,
//        comma-separated; listed one by one on purpose, there is no
//        "all private addresses" shortcut.
//      TRUSTED_PROXY_HEADER - the ONE header that proxy overwrites with the
//        client's address: "x-real-ip" or "x-movienest-client-ip".
//      Only a connection FROM a listed address has that header read; every
//      other connection is counted by its own address.
//  - CLIENT_IP_TRUST=entry-secret
//      An entry point (a CDN, a proxy) not recognisable by its address. On
//      every request it must overwrite "x-movienest-entry-secret" with the
//      shared secret and "x-movienest-client-ip" with the client's address.
//      TRUSTED_ENTRY_SECRET - that secret: at least 32 characters, no
//        spaces or commas, not NEXTAUTH_SECRET or RATE_LIMIT_KEY_SECRET.
//      TRUSTED_ENTRY_SECRET_PREVIOUS - optional, same rules, for a change
//        without a gap: the new value into TRUSTED_ENTRY_SECRET, the old
//        one here, switch the entry point, then remove this one.
//      A request without the right secret has NO client address - the
//      connection's own address is not used instead.
//
// Production: CLIENT_IP_TRUST must be set - nothing is assumed. A variable
// of another mode is an error: it would only look as if it were in force.
// "x-forwarded-for" is never read, in any mode. Messages name the variable
// and never repeat its value (`SettingError`).

export type ClientIpTrust = "none" | "proxy-address" | "entry-secret";

export const TRUSTED_PROXY_HEADERS = ["x-real-ip", "x-movienest-client-ip"] as const;
export type TrustedProxyHeader = typeof TRUSTED_PROXY_HEADERS[number];

export type ClientIpConfig =
    | { trust: "none" }
    | { trust: "proxy-address"; proxies: string[]; header: TrustedProxyHeader }
    | { trust: "entry-secret"; secrets: string[] };

export const TRUSTED_ENTRY_SECRET_MIN_LENGTH = 32;
const MAX_TRUSTED_PROXY_ENTRIES = 64;

const TRUST_NAMES: readonly string[] = ["none", "proxy-address", "entry-secret"];

function entrySecret(name: string, value: string, env: Record<string, string | undefined>): string {
    if (value.length < TRUSTED_ENTRY_SECRET_MIN_LENGTH) {
        throw new SettingError(`[env] ${name} is too short: at least ${TRUSTED_ENTRY_SECRET_MIN_LENGTH} characters are required`);
    }
    // It travels in a header: two header lines arrive joined by a comma, so
    // a comma inside the secret could not be told from a repeated header.
    if (/[\s,]/.test(value)) {
        throw new SettingError(`[env] ${name} must not contain spaces or commas`);
    }
    if (value === env.NEXTAUTH_SECRET || value === env.RATE_LIMIT_KEY_SECRET) {
        throw new SettingError(`[env] ${name} must not be the same value as NEXTAUTH_SECRET or RATE_LIMIT_KEY_SECRET`);
    }
    return value;
}

export function readClientIpConfig(
    env: Record<string, string | undefined> = process.env,
): ClientIpConfig {
    const production = env.NODE_ENV === "production";
    const raw        = env.CLIENT_IP_TRUST?.trim() || undefined;

    if (raw === undefined && production) {
        throw new SettingError(
            '[env] CLIENT_IP_TRUST must be set in production: "none", "proxy-address" or "entry-secret". ' +
            "It says whose word about a caller's network address is believed; nothing is assumed.",
        );
    }
    if (raw !== undefined && !TRUST_NAMES.includes(raw)) {
        throw new SettingError('[env] Invalid CLIENT_IP_TRUST. Allowed values: "none", "proxy-address", "entry-secret".');
    }
    const trust = (raw ?? "none") as ClientIpTrust;

    const proxies  = env.TRUSTED_PROXY_ADDRESSES?.trim() || undefined;
    const header   = env.TRUSTED_PROXY_HEADER?.trim().toLowerCase() || undefined;
    const secret   = env.TRUSTED_ENTRY_SECRET || undefined;
    const previous = env.TRUSTED_ENTRY_SECRET_PREVIOUS || undefined;

    const foreign = (names: Array<[string, string | undefined]>) => {
        const set = names.filter(([, value]) => value !== undefined).map(([name]) => name);
        if (set.length > 0) {
            throw new SettingError(
                `[env] ${set.join(" and ")} ${set.length > 1 ? "are" : "is"} set, but CLIENT_IP_TRUST is "${trust}": ` +
                "a setting of another mode is not in force. Remove it, or choose that mode.",
            );
        }
    };

    if (trust === "none") {
        foreign([
            ["TRUSTED_PROXY_ADDRESSES", proxies], ["TRUSTED_PROXY_HEADER", header],
            ["TRUSTED_ENTRY_SECRET", secret], ["TRUSTED_ENTRY_SECRET_PREVIOUS", previous],
        ]);
        return { trust };
    }

    if (trust === "proxy-address") {
        foreign([["TRUSTED_ENTRY_SECRET", secret], ["TRUSTED_ENTRY_SECRET_PREVIOUS", previous]]);
        if (proxies === undefined) {
            throw new SettingError("[env] Missing required env var: TRUSTED_PROXY_ADDRESSES (required when CLIENT_IP_TRUST=proxy-address)");
        }
        const list = proxies.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "");
        if (list.length === 0 || list.length > MAX_TRUSTED_PROXY_ENTRIES) {
            throw new SettingError(`[env] TRUSTED_PROXY_ADDRESSES must list 1 to ${MAX_TRUSTED_PROXY_ENTRIES} addresses or CIDR blocks`);
        }
        if (header === undefined) {
            throw new SettingError("[env] Missing required env var: TRUSTED_PROXY_HEADER (required when CLIENT_IP_TRUST=proxy-address)");
        }
        if (!(TRUSTED_PROXY_HEADERS as readonly string[]).includes(header)) {
            throw new SettingError(
                `[env] Invalid TRUSTED_PROXY_HEADER. Allowed values: ${TRUSTED_PROXY_HEADERS.map((h) => `"${h}"`).join(", ")}.`,
            );
        }
        return { trust, proxies: list, header: header as TrustedProxyHeader };
    }

    foreign([["TRUSTED_PROXY_ADDRESSES", proxies], ["TRUSTED_PROXY_HEADER", header]]);
    if (secret === undefined) {
        throw new SettingError("[env] Missing required env var: TRUSTED_ENTRY_SECRET (required when CLIENT_IP_TRUST=entry-secret)");
    }
    const secrets = [entrySecret("TRUSTED_ENTRY_SECRET", secret, env)];
    if (previous !== undefined) {
        if (previous === secret) {
            throw new SettingError("[env] TRUSTED_ENTRY_SECRET_PREVIOUS must not be the same value as TRUSTED_ENTRY_SECRET");
        }
        secrets.push(entrySecret("TRUSTED_ENTRY_SECRET_PREVIOUS", previous, env));
    }
    return { trust, secrets };
}

let clientIpConfigRead: ClientIpConfig | undefined;

/** The client-address settings, read and checked once per process. Throws on a wrong setting. */
export function clientIpConfig(): ClientIpConfig {
    return (clientIpConfigRead ??= readClientIpConfig());
}
