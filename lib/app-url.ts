import { SettingError } from "@/lib/setting-error";

/** Where the app is without a configured address - outside production only. */
const LOCAL_ORIGIN = "http://localhost:3000";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Asked of the address as it is written: the URL parser takes a path like `/a/..` away. */
const BARE_ADDRESS = /^https?:\/\/[^\s/\\?#@]+\/?$/i;

/**
 * The app's own address (`NEXT_PUBLIC_APP_URL`), spelled as a browser spells
 * `Origin`: lower case, no default port, nothing after the host. Throws on an
 * address that is not a bare one, and in production on a missing one or on
 * plain http outside this computer. `instrumentation.ts` asks for it at the
 * start, so a server with a wrong address serves nothing.
 *
 * `env` is a parameter for a reason: Next.js replaces a written-out
 * `process.env.NEXT_PUBLIC_APP_URL` by the value of the BUILD, in the code of
 * the server too. Read through a variable it is the value of the running server.
 */
export function appOrigin(env: Record<string, string | undefined> = process.env): string {
    const production = env.NODE_ENV === "production";
    const raw        = env.NEXT_PUBLIC_APP_URL?.trim();

    if (!raw) {
        if (production) throw new SettingError("[env] NEXT_PUBLIC_APP_URL must be set in production: the public address of the app");
        return LOCAL_ORIGIN;
    }

    if (!BARE_ADDRESS.test(raw) || !URL.canParse(raw)) {
        throw new SettingError("[env] NEXT_PUBLIC_APP_URL must be a scheme and a host, with nothing after them: https://app.example.com");
    }
    const url = new URL(raw);
    if (production && url.protocol !== "https:" && !LOOPBACK_HOSTS.has(url.hostname)) {
        throw new SettingError("[env] NEXT_PUBLIC_APP_URL must start with https:// in production (http:// only on this computer)");
    }
    return url.origin;
}

/**
 * The start of a link that leaves the app (emails). `NEXTAUTH_URL` is required
 * in production (`lib/env.ts`).
 */
export function appBaseUrl(): string {
    return (process.env.NEXTAUTH_URL ?? appOrigin()).replace(/\/$/, "");
}
