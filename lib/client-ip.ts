import { createHash, timingSafeEqual } from "crypto";
import { BlockList, isIPv6 } from "net";
import { clientIpConfig, type ClientIpConfig, type ClientIpTrust, type TrustedProxyHeader } from "@/lib/env";
import { RateLimitUnavailableError, type RateLimitKey } from "@/lib/rate-limit";
import { SettingError } from "@/lib/setting-error";

/**
 * The network address of whoever sent a request - the ONE place it is
 * worked out; nothing else in the app reads an address header. Only the
 * three per-address request limits use it (sign-in email, code entry,
 * nickname): it is not logged, stored or put on a session, and the limiter
 * keeps only an HMAC of it (`lib/rate-limit.ts`).
 *
 * Every header can be sent by the client, so a header alone proves nothing.
 * `server.js` owns the HTTP server and writes the CONNECTION's address into
 * `x-movienest-peer-address` on every request, replacing whatever the
 * client sent under that name. The rest depends on what stands in front of
 * the app (`CLIENT_IP_TRUST`, rules in `lib/env.ts`):
 *
 *   none           the connection is the client;
 *   proxy-address  a connection FROM a listed proxy address has one named
 *                  header read; any other connection is counted by its
 *                  own address - its headers are not looked at;
 *   entry-secret   a request with the entry point's secret has the entry
 *                  point's address header read; one without the right
 *                  secret has NO address (the connection's own address is
 *                  not used instead).
 *
 * The boundary is always checked BEFORE the header is read.
 * `x-forwarded-for`, `forwarded`, `cf-connecting-ip`, `true-client-ip` and
 * the like are never read, in any mode.
 *
 * One address = an IPv4 address, or an IPv6 /64 (a subscriber usually holds
 * a whole /64, so counting single IPv6 addresses would let the limit be
 * walked around without forging anything); `::ffff:1.2.3.4` is that IPv4.
 *
 * When the address cannot be worked out (no stamp, not an address, a header
 * sent twice, a missing or wrong secret) the answer is
 * `ClientAddressUnavailableError`, never a made-up or shared identifier:
 * routes answer 503, a sign-in is refused as "SignInUnavailable", and no
 * counter is created.
 */

/** Written by `server.js` on every request (the same name is there; a test keeps the two equal). */
export const PEER_ADDRESS_HEADER = "x-movienest-peer-address";
/** Written by a trusted entry point: the client's address. */
export const CLIENT_IP_HEADER = "x-movienest-client-ip";
/** Written by a trusted entry point: the shared secret. */
export const ENTRY_SECRET_HEADER = "x-movienest-entry-secret";

/** Set by `server.js` before Next.js starts. */
const SERVER_MARK = Symbol.for("movienest.server");

/** Longer than any address in text form; anything longer is not looked at. */
const MAX_ADDRESS_TEXT = 64;
const MAX_SECRET_TEXT = 512;

export type ClientAddressFailure =
    | "setup"
    | "no-connection-address"
    | "bad-connection-address"
    | "address-header-missing"
    | "address-header-repeated"
    | "address-header-invalid"
    | "secret-missing"
    | "secret-repeated"
    | "secret-wrong";

/**
 * The caller's address could not be worked out. A `RateLimitUnavailableError`
 * on purpose: every place that already refuses when a limit cannot be
 * checked refuses for this as well, with the same answers.
 */
export class ClientAddressUnavailableError extends RateLimitUnavailableError {
    readonly reason: ClientAddressFailure;

    constructor(reason: ClientAddressFailure) {
        super("client address", undefined);
        this.name = "ClientAddressUnavailableError";
        this.message = `The client address cannot be determined: ${reason}`;
        this.reason = reason;
    }
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

export type NetworkAddress = {
    family: 4 | 6;
    /** The whole address in one fixed spelling - for comparing with a list. */
    text: string;
    /** What the limits count: the IPv4 address, or the IPv6 /64. */
    key: string;
};

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function ipv4(text: string): NetworkAddress | null {
    return IPV4.test(text) ? { family: 4, text, key: text } : null;
}

/** The eight 16-bit groups of an IPv6 address that `isIPv6` has accepted. */
function ipv6Groups(text: string): number[] | null {
    let work = text;
    // An IPv4 tail ("::ffff:1.2.3.4") is the last two groups.
    const lastColon = work.lastIndexOf(":");
    const tail = work.slice(lastColon + 1);
    if (tail.includes(".")) {
        const match = IPV4.exec(tail);
        if (!match) return null;
        const [a, b, c, d] = match.slice(1).map(Number);
        work = `${work.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const halves = work.split("::");
    if (halves.length > 2) return null;
    const head = halves[0] === "" ? [] : halves[0].split(":");
    const rest = halves.length === 2 ? (halves[1] === "" ? [] : halves[1].split(":")) : [];
    const missing = 8 - head.length - rest.length;
    if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
    const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest].map((g) => parseInt(g, 16));
    return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/**
 * An address in any of its valid spellings -> one spelling, or null for
 * anything that is not exactly one address: empty, too long, a list, an
 * address with a port, a host name, text.
 *
 * Accepted on top of the plain forms: surrounding spaces, an IPv6 address
 * in square brackets, upper case, a zone suffix ("%eth0" - dropped).
 */
export function normalizeAddress(input: unknown): NetworkAddress | null {
    if (typeof input !== "string") return null;
    let text = input.trim();
    if (text.length === 0 || text.length > MAX_ADDRESS_TEXT) return null;
    if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);

    const zone = text.indexOf("%");
    if (zone >= 0) {
        if (!text.includes(":") || !/^[0-9A-Za-z_.~-]{1,32}$/.test(text.slice(zone + 1))) return null;
        text = text.slice(0, zone);
    }

    const v4 = ipv4(text);
    if (v4) return v4;
    if (!isIPv6(text)) return null;

    const groups = ipv6Groups(text.toLowerCase());
    if (!groups) return null;
    // ::ffff:a.b.c.d - an IPv4 address written as IPv6.
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
        return ipv4(`${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`);
    }
    const hex = groups.map((g) => g.toString(16));
    return { family: 6, text: hex.join(":"), key: `${hex.slice(0, 4).join(":")}::/64` };
}

// ---------------------------------------------------------------------------
// The rules in force
// ---------------------------------------------------------------------------

type Rules =
    | { trust: "none" }
    | { trust: "proxy-address"; proxies: BlockList; header: TrustedProxyHeader }
    | { trust: "entry-secret"; digests: Buffer[] };

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

function proxyList(entries: string[]): BlockList {
    const list = new BlockList();
    for (const [index, entry] of entries.entries()) {
        const slash = entry.indexOf("/");
        const address = normalizeAddress(slash < 0 ? entry : entry.slice(0, slash));
        const prefixText = slash < 0 ? null : entry.slice(slash + 1);
        const bits = address?.family === 4 ? 32 : 128;
        const prefix = prefixText === null ? bits : /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : NaN;
        // A block of "everything" would make every caller a trusted proxy.
        if (!address || !Number.isInteger(prefix) || prefix < 1 || prefix > bits) {
            throw new SettingError(`[env] TRUSTED_PROXY_ADDRESSES: entry ${index + 1} is not an address or a CIDR block (a prefix of 0 is not accepted)`);
        }
        list.addSubnet(address.text, prefix, address.family === 4 ? "ipv4" : "ipv6");
    }
    return list;
}

function buildRules(config: ClientIpConfig): Rules {
    if (config.trust === "proxy-address") {
        return { trust: config.trust, proxies: proxyList(config.proxies), header: config.header };
    }
    if (config.trust === "entry-secret") {
        return { trust: config.trust, digests: config.secrets.map(digest) };
    }
    return { trust: "none" };
}

let rulesInUse: Rules | undefined;

/**
 * Reads and checks the settings; throws on a wrong one. Called when the
 * server starts (`instrumentation.ts`), so that a wrong setting is found
 * then and not by the first person who tries to sign in.
 */
export function checkClientIpSetup(): ClientIpTrust {
    return (rulesInUse ??= buildRules(clientIpConfig())).trust;
}

/** Whether the app runs behind `server.js` (which is what writes the connection's address). */
export function startedThroughServer(): boolean {
    const mark = (globalThis as unknown as Record<symbol, { peerAddressHeader?: string } | undefined>)[SERVER_MARK];
    return mark?.peerAddressHeader === PEER_ADDRESS_HEADER;
}

// ---------------------------------------------------------------------------
// Reading a request
// ---------------------------------------------------------------------------

/** The headers of a request, as a route handler has them or as NextAuth hands them on. */
export type HeaderBag = Headers | Record<string, string | string[] | undefined>;

type OneValue = { state: "missing" } | { state: "repeated" } | { state: "one"; value: string };

/**
 * The single value of a header. Two header lines of one name arrive joined
 * by a comma, and neither an address nor the secret can contain a comma -
 * so a comma means "sent more than once", and that is never accepted.
 */
function single(headers: HeaderBag, name: string): OneValue {
    const raw = typeof (headers as Headers).get === "function"
        ? (headers as Headers).get(name)
        : (headers as Record<string, string | string[] | undefined>)[name];
    if (raw === null || raw === undefined) return { state: "missing" };
    if (Array.isArray(raw)) {
        return raw.length === 1 ? single({ [name]: raw[0] }, name) : raw.length === 0 ? { state: "missing" } : { state: "repeated" };
    }
    const value = raw.trim();
    if (value === "") return { state: "missing" };
    if (value.includes(",")) return { state: "repeated" };
    return { state: "one", value };
}

function secretMatches(given: string, digests: Buffer[]): boolean {
    if (given.length > MAX_SECRET_TEXT) return false;
    const candidate = digest(given);
    let matches = false;
    // Every configured secret is compared, and each comparison takes the
    // same time whatever the candidate is.
    for (const known of digests) matches = timingSafeEqual(candidate, known) || matches;
    return matches;
}

// ---------------------------------------------------------------------------
// One line in the log per kind of failure, not one per request
// ---------------------------------------------------------------------------

const LOG_EVERY_MS = 60 * 1000;
const lastLogged = new Map<ClientAddressFailure, { at: number; since: number }>();

const HINTS: Partial<Record<ClientAddressFailure, string>> = {
    "setup":                  "the client-address settings cannot be read",
    "no-connection-address":  "the app must be started through server.js (npm run dev / npm start)",
    "address-header-missing": "the trusted proxy or entry point did not send the client's address",
    "secret-missing":         "a request reached the app without passing the trusted entry point",
    "secret-wrong":           "a request carried a wrong entry secret",
};

function fail(reason: ClientAddressFailure): never {
    const now = Date.now();
    const seen = lastLogged.get(reason);
    if (!seen || now - seen.at >= LOG_EVERY_MS) {
        // The kind of the failure only: no address, no header value, no secret.
        console.error(
            `[client-ip] the client address cannot be determined (${reason}${HINTS[reason] ? ` - ${HINTS[reason]}` : ""}); ` +
            `requests limited per address are refused${seen && seen.since > 0 ? ` (${seen.since} more since the last line)` : ""}`,
        );
        lastLogged.set(reason, { at: now, since: 0 });
    } else {
        seen.since++;
    }
    throw new ClientAddressUnavailableError(reason);
}

function addressFrom(headers: HeaderBag, name: string): string {
    const sent = single(headers, name);
    if (sent.state === "missing") fail("address-header-missing");
    if (sent.state === "repeated") fail("address-header-repeated");
    const address = normalizeAddress(sent.value);
    if (!address) fail("address-header-invalid");
    return address.key;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * What the limits count for this request: an IPv4 address or an IPv6 /64.
 * Throws `ClientAddressUnavailableError` when it cannot be worked out.
 */
export function clientAddress(headers: HeaderBag): string {
    let rules: Rules;
    try {
        rules = (rulesInUse ??= buildRules(clientIpConfig()));
    } catch {
        fail("setup");
    }

    if (rules.trust === "entry-secret") {
        // The boundary first: the secret. The address header is not even
        // looked at without it, and the connection's own address is no
        // substitute.
        const secret = single(headers, ENTRY_SECRET_HEADER);
        if (secret.state === "missing") fail("secret-missing");
        if (secret.state === "repeated") fail("secret-repeated");
        if (!secretMatches(secret.value, rules.digests)) fail("secret-wrong");
        return addressFrom(headers, CLIENT_IP_HEADER);
    }

    const stamped = single(headers, PEER_ADDRESS_HEADER);
    if (stamped.state !== "one") fail("no-connection-address");
    const peer = normalizeAddress(stamped.value);
    if (!peer) fail("bad-connection-address");

    if (rules.trust === "none") return peer.key;

    // proxy-address. The boundary first: is this connection one of the
    // listed proxies? If not, the connection itself is the caller and none
    // of its headers is read.
    if (!rules.proxies.check(peer.text, peer.family === 4 ? "ipv4" : "ipv6")) return peer.key;
    return addressFrom(headers, rules.header);
}

/** The key of a limit that counts per network address. Throws like `clientAddress`. */
export function ipLimitKey(scope: string, headers: HeaderBag): RateLimitKey {
    return { scope, id: clientAddress(headers) };
}

/** For tests: forget the settings and what was logged. */
export function resetClientIpForTests(): void {
    rulesInUse = undefined;
    lastLogged.clear();
}
