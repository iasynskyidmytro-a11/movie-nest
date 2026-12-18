import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";

// `lib/client-ip.ts` - the one place that works out the network address of
// a caller. What is pinned here: an address is taken only from what is
// trusted (the connection itself, a listed proxy, an entry point with the
// secret), the boundary is checked before any header is read, nothing a
// client sends can choose the address, and when no trustworthy address is
// there the answer is an error - never a made-up or shared identifier.

type Config =
    | { trust: "none" }
    | { trust: "proxy-address"; proxies: string[]; header: "x-real-ip" | "x-movienest-client-ip" }
    | { trust: "entry-secret"; secrets: string[] };

const config = vi.hoisted(() => ({ current: { trust: "none" } as unknown, throws: null as Error | null }));
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => { if (config.throws) throw config.throws; return config.current; },
}));

import {
    clientAddress,
    ipLimitKey,
    normalizeAddress,
    checkClientIpSetup,
    startedThroughServer,
    resetClientIpForTests,
    ClientAddressUnavailableError,
    PEER_ADDRESS_HEADER,
    CLIENT_IP_HEADER,
    ENTRY_SECRET_HEADER,
} from "@/lib/client-ip";
import { RateLimitUnavailableError } from "@/lib/rate-limit";

const SECRET   = "entry-secret-of-the-test-0123456789-abcdefghij";
const PREVIOUS = "the-secret-that-was-valid-before-0123456789-zz";

function use(next: Config) {
    config.current = next;
    config.throws = null;
    resetClientIpForTests();
}

const peer = (address: string, more: Record<string, string> = {}) => ({ [PEER_ADDRESS_HEADER]: address, ...more });
const reasonOf = (headers: Record<string, string | string[] | undefined> | Headers) => {
    try {
        return `address:${clientAddress(headers)}`;
    } catch (error) {
        return error instanceof ClientAddressUnavailableError ? error.reason : `other:${String(error)}`;
    }
};

// Every header a client might try, with addresses that must never come out.
const FORGED = {
    "x-forwarded-for":          "198.51.100.1, 198.51.100.2",
    "x-real-ip":                "198.51.100.3",
    "forwarded":                "for=198.51.100.4;proto=https",
    "cf-connecting-ip":         "198.51.100.5",
    "true-client-ip":           "198.51.100.6",
    "x-client-ip":              "198.51.100.7",
    "x-cluster-client-ip":      "198.51.100.8",
    "fastly-client-ip":         "198.51.100.9",
    "x-original-forwarded-for": "198.51.100.10",
    "x-movienest-client-ip":    "198.51.100.11",
    "x-movienest-entry-secret": "a-guess-at-the-secret-0123456789-0123456789",
};

let logged: MockInstance<typeof console.error>;

beforeEach(() => {
    use({ trust: "none" });
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    logged.mockRestore();
    vi.useRealTimers();
});

// ── addresses ────────────────────────────────────────────────────────────────

describe("normalizeAddress - IPv4", () => {
    it.each(["203.0.113.7", "0.0.0.0", "255.255.255.255", "10.0.0.1", "  203.0.113.7  "])("accepts %j", (text) => {
        expect(normalizeAddress(text)).toEqual({ family: 4, text: text.trim(), key: text.trim() });
    });

    it.each([
        ["an octet above 255",          "203.0.113.256"],
        ["three octets",                "203.0.113"],
        ["five octets",                 "203.0.113.7.1"],
        ["a leading zero",              "203.0.113.07"],
        ["a port",                      "203.0.113.7:8080"],
        ["a list",                      "203.0.113.7, 198.51.100.1"],
        ["a space inside",              "203.0. 113.7"],
        ["hex",                         "0xcb.0.113.7"],
        ["a host name",                 "example.com"],
        ["the word unknown",            "unknown"],
        ["empty",                       ""],
        ["only spaces",                 "   "],
        ["brackets around IPv4 + port", "[203.0.113.7]:80"],
        ["a zone on IPv4",              "203.0.113.7%eth0"],
    ])("refuses %s", (_what, text) => {
        expect(normalizeAddress(text)).toBeNull();
    });

    it.each([undefined, null, 42, {}, ["203.0.113.7"]])("refuses what is not text (%j)", (value) => {
        expect(normalizeAddress(value)).toBeNull();
    });
});

describe("normalizeAddress - IPv6, counted by its /64", () => {
    it.each([
        ["written out in full",       "2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd"],
        ["shortened",                 "2001:db8:1:2:aaaa:bbbb:cccc:dddd"],
        ["in upper case",             "2001:DB8:1:2:AAAA:BBBB:CCCC:DDDD"],
        ["in square brackets",        "[2001:db8:1:2:aaaa:bbbb:cccc:dddd]"],
        ["with a zone",               "2001:db8:1:2:aaaa:bbbb:cccc:dddd%eth0"],
        ["another host of that /64",  "2001:db8:1:2::1"],
        ["...and another",            "2001:db8:1:2:ffff:ffff:ffff:ffff"],
        ["with an IPv4 tail",         "2001:db8:1:2::203.0.113.7"],
    ])("%s is the same /64", (_what, text) => {
        expect(normalizeAddress(text)?.key).toBe("2001:db8:1:2::/64");
        expect(normalizeAddress(text)?.family).toBe(6);
    });

    it("the next /64 is somebody else", () => {
        expect(normalizeAddress("2001:db8:1:3::1")?.key).toBe("2001:db8:1:3::/64");
        expect(normalizeAddress("2001:db8:1:3::1")?.key).not.toBe(normalizeAddress("2001:db8:1:2::1")?.key);
    });

    it("the loopback and the all-zero address have a spelling too", () => {
        expect(normalizeAddress("::1")?.key).toBe("0:0:0:0::/64");
        expect(normalizeAddress("::")?.key).toBe("0:0:0:0::/64");
        expect(normalizeAddress("::1")?.text).toBe("0:0:0:0:0:0:0:1");
    });

    it.each([
        ["nine groups",         "1:2:3:4:5:6:7:8:9"],
        ["two shortenings",     "2001::db8::1"],
        ["a group too long",    "2001:db8:12345::1"],
        ["not hex",             "2001:db8:g::1"],
        ["a port",              "[2001:db8::1]:443"],
        ["only one bracket",    "[2001:db8::1"],
        ["a zone with a space", "fe80::1%eth 0"],
        ["a zone too long",     `fe80::1%${"z".repeat(33)}`],
        ["a prefix length",     "2001:db8::/32"],
    ])("refuses %s", (_what, text) => {
        expect(normalizeAddress(text)).toBeNull();
    });
});

describe("normalizeAddress - an IPv4 address written as IPv6", () => {
    it.each(["::ffff:203.0.113.7", "::FFFF:203.0.113.7", "::ffff:cb00:7107", "0:0:0:0:0:ffff:203.0.113.7", "[::ffff:203.0.113.7]"])(
        "%s is the IPv4 address 203.0.113.7",
        (text) => {
            expect(normalizeAddress(text)).toEqual({ family: 4, text: "203.0.113.7", key: "203.0.113.7" });
        },
    );

    it("an address that only looks similar stays IPv6", () => {
        expect(normalizeAddress("::fffe:203.0.113.7")?.family).toBe(6);
        expect(normalizeAddress("::203.0.113.7")?.family).toBe(6);
    });
});

describe("normalizeAddress - length", () => {
    it("nothing longer than an address can be is even looked at", () => {
        expect(normalizeAddress("1".repeat(65))).toBeNull();
        expect(normalizeAddress(`203.0.113.7${" ".repeat(100000)}`)).not.toBeNull();     // surrounding spaces are not the address
        expect(normalizeAddress(`${"2001:db8:".repeat(2000)}:1`)).toBeNull();
    });
});

// ── none ─────────────────────────────────────────────────────────────────────

describe("none - nothing stands in front of the app: the connection is the caller", () => {
    it("the address of the connection is the address", () => {
        expect(clientAddress(peer("203.0.113.7"))).toBe("203.0.113.7");
        expect(clientAddress(peer("::ffff:203.0.113.7"))).toBe("203.0.113.7");
        expect(clientAddress(peer("2001:db8:1:2::99"))).toBe("2001:db8:1:2::/64");
        expect(clientAddress(peer("::1"))).toBe("0:0:0:0::/64");
    });

    it("no header a client can send changes it", () => {
        expect(clientAddress(peer("203.0.113.7", FORGED))).toBe("203.0.113.7");
    });

    it.each(Object.entries(FORGED))("%s alone gives no address at all", (name, value) => {
        expect(reasonOf({ [name]: value })).toBe("no-connection-address");
    });

    it("the same through a Headers object, whatever the spelling of the names", () => {
        const headers = new Headers({ "X-MovieNest-Peer-Address": "203.0.113.7", "X-Forwarded-For": "198.51.100.1", "X-Real-IP": "198.51.100.3" });
        expect(clientAddress(headers)).toBe("203.0.113.7");
    });

    it("no address of the connection (the app was not started through server.js): an error", () => {
        expect(reasonOf({})).toBe("no-connection-address");
        expect(reasonOf({ [PEER_ADDRESS_HEADER]: "" })).toBe("no-connection-address");
        expect(reasonOf({ [PEER_ADDRESS_HEADER]: undefined })).toBe("no-connection-address");
        expect(reasonOf(new Headers())).toBe("no-connection-address");
    });

    it("two values under that name cannot come from server.js: an error, not the first or the last of them", () => {
        expect(reasonOf(peer("203.0.113.7, 198.51.100.1"))).toBe("no-connection-address");
        expect(reasonOf({ [PEER_ADDRESS_HEADER]: ["203.0.113.7", "198.51.100.1"] })).toBe("no-connection-address");
    });

    it("something that is not an address: an error", () => {
        for (const junk of ["unknown", "localhost", "203.0.113.7:8080", "x".repeat(5000), "203.0.113.999", "<script>", "' OR 1=1 --"]) {
            expect(reasonOf(peer(junk))).toBe("bad-connection-address");
        }
    });
});

// ── proxy-address ────────────────────────────────────────────────────────────

describe("proxy-address - a proxy with a known address stands in front", () => {
    beforeEach(() => use({ trust: "proxy-address", proxies: ["10.0.0.5", "192.0.2.0/28", "fd00:aa::/64"], header: "x-real-ip" }));

    it("a connection FROM the proxy: the address is what the proxy wrote", () => {
        expect(clientAddress(peer("10.0.0.5", { "x-real-ip": "203.0.113.7" }))).toBe("203.0.113.7");
        expect(clientAddress(peer("192.0.2.9", { "x-real-ip": "2001:db8:1:2::99" }))).toBe("2001:db8:1:2::/64");
        expect(clientAddress(peer("fd00:aa::1234", { "x-real-ip": "::ffff:203.0.113.7" }))).toBe("203.0.113.7");
    });

    it("the proxy seen as an IPv4 address written as IPv6 is still the proxy", () => {
        expect(clientAddress(peer("::ffff:10.0.0.5", { "x-real-ip": "203.0.113.7" }))).toBe("203.0.113.7");
    });

    it("a connection from ANY OTHER address is the caller itself - its headers are not read, whatever they say", () => {
        expect(clientAddress(peer("10.0.0.6", { "x-real-ip": "203.0.113.7" }))).toBe("10.0.0.6");
        expect(clientAddress(peer("192.0.2.16", { "x-real-ip": "203.0.113.7" }))).toBe("192.0.2.16");          // one past the block
        expect(clientAddress(peer("198.51.100.200", FORGED))).toBe("198.51.100.200");
        expect(clientAddress(peer("fd00:ab::1", { "x-real-ip": "203.0.113.7" }))).toBe("fd00:ab:0:0::/64");
    });

    it("private addresses are not trusted just for being private", () => {
        for (const address of ["10.0.0.1", "172.16.0.1", "192.168.1.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "fc00::1", "fe80::1", "::1"]) {
            expect(clientAddress(peer(address, { "x-real-ip": "203.0.113.7" }))).not.toBe("203.0.113.7");
        }
    });

    it("the proxy sent no address, or not exactly one, or not an address: an error - the proxy's own address is not used instead", () => {
        expect(reasonOf(peer("10.0.0.5"))).toBe("address-header-missing");
        expect(reasonOf(peer("10.0.0.5", { "x-real-ip": " " }))).toBe("address-header-missing");
        expect(reasonOf(peer("10.0.0.5", { "x-real-ip": "198.51.100.1, 203.0.113.7" }))).toBe("address-header-repeated");
        expect(reasonOf(peer("10.0.0.5", { "x-real-ip": "203.0.113.7:443" }))).toBe("address-header-invalid");
        expect(reasonOf(peer("10.0.0.5", { "x-real-ip": "unknown" }))).toBe("address-header-invalid");
        expect(reasonOf(peer("10.0.0.5", { "x-real-ip": "x".repeat(10000) }))).toBe("address-header-invalid");
    });

    it("only the ONE named header is read from the proxy - never x-forwarded-for or any other", () => {
        const others = { ...FORGED } as Record<string, string>;
        delete others["x-real-ip"];
        expect(reasonOf(peer("10.0.0.5", others))).toBe("address-header-missing");
        expect(clientAddress(peer("10.0.0.5", { ...others, "x-real-ip": "203.0.113.7" }))).toBe("203.0.113.7");
    });

    it("the other allowed header name works the same way", () => {
        use({ trust: "proxy-address", proxies: ["10.0.0.5"], header: "x-movienest-client-ip" });
        expect(clientAddress(peer("10.0.0.5", { [CLIENT_IP_HEADER]: "203.0.113.7", "x-real-ip": "198.51.100.3" }))).toBe("203.0.113.7");
        expect(reasonOf(peer("10.0.0.5", { "x-real-ip": "198.51.100.3" }))).toBe("address-header-missing");
    });

    it("the boundary is checked first: without the connection's address nothing is read", () => {
        expect(reasonOf({ "x-real-ip": "203.0.113.7" })).toBe("no-connection-address");
        expect(reasonOf(peer("not-an-address", { "x-real-ip": "203.0.113.7" }))).toBe("bad-connection-address");
    });

    it.each([
        ["text",                     ["the-proxy"]],
        ["a host name",              ["proxy.internal"]],
        ["a block of everything",    ["0.0.0.0/0"]],
        ["the same for IPv6",        ["::/0"]],
        ["a prefix that is too long", ["10.0.0.0/33"]],
        ["a prefix that is not one", ["10.0.0.0/8a"]],
        ["an address with a port",   ["10.0.0.5:8080"]],
    ])("a list with %s is refused when the server starts", (_what, proxies) => {
        use({ trust: "proxy-address", proxies, header: "x-real-ip" });
        expect(() => checkClientIpSetup()).toThrow("TRUSTED_PROXY_ADDRESSES");
        // And at request time it is an error too, not a guess.
        expect(reasonOf(peer("10.0.0.5", { "x-real-ip": "203.0.113.7" }))).toBe("setup");
    });
});

// ── entry-secret ─────────────────────────────────────────────────────────────

describe("entry-secret - an entry point that proves itself with a secret", () => {
    beforeEach(() => use({ trust: "entry-secret", secrets: [SECRET] }));

    /** A request as the entry point sends it. `null` leaves a header out. */
    const entry = (address: string | null, secret: string | null = SECRET, more: Record<string, string> = {}) => ({
        ...(address === null ? {} : { [CLIENT_IP_HEADER]: address }),
        ...(secret === null ? {} : { [ENTRY_SECRET_HEADER]: secret }),
        ...more,
    });

    it("the right secret: the address is what the entry point wrote", () => {
        expect(clientAddress(entry("203.0.113.7"))).toBe("203.0.113.7");
        expect(clientAddress(entry("2001:db8:1:2::99"))).toBe("2001:db8:1:2::/64");
        expect(clientAddress(entry("::ffff:203.0.113.7"))).toBe("203.0.113.7");
    });

    it("no secret: no address - also for a client that sends the address header itself", () => {
        expect(reasonOf(entry("203.0.113.7", null))).toBe("secret-missing");
        expect(reasonOf(entry("203.0.113.7", ""))).toBe("secret-missing");
        expect(reasonOf({})).toBe("secret-missing");
    });

    it("a wrong secret: no address", () => {
        for (const wrong of [SECRET + "x", SECRET.slice(0, -1), SECRET.toUpperCase(), "x", "a-guess-at-the-secret-0123456789-0123456789", SECRET.split("").reverse().join("")]) {
            expect(reasonOf(entry("203.0.113.7", wrong))).toBe("secret-wrong");
        }
    });

    it("the secret sent twice - even twice the right one - is refused", () => {
        expect(reasonOf(entry("203.0.113.7", `${SECRET}, ${SECRET}`))).toBe("secret-repeated");
        expect(reasonOf(entry("203.0.113.7", `wrong, ${SECRET}`))).toBe("secret-repeated");
        expect(reasonOf({ [CLIENT_IP_HEADER]: "203.0.113.7", [ENTRY_SECRET_HEADER]: [SECRET, SECRET] })).toBe("secret-repeated");
    });

    it("a wrong or missing secret is NEVER replaced by the address of the connection", () => {
        expect(reasonOf({ ...peer("203.0.113.7"), ...entry("198.51.100.1", "wrong-secret-0123456789-0123456789-0123") })).toBe("secret-wrong");
        expect(reasonOf(peer("203.0.113.7"))).toBe("secret-missing");
        expect(reasonOf(peer("203.0.113.7", FORGED))).toBe("secret-wrong");
    });

    it("the right secret but no address, two addresses, or not an address: an error", () => {
        expect(reasonOf(entry(null))).toBe("address-header-missing");
        expect(reasonOf(entry(""))).toBe("address-header-missing");
        expect(reasonOf(entry("198.51.100.1, 203.0.113.7"))).toBe("address-header-repeated");
        expect(reasonOf({ [ENTRY_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: ["198.51.100.1", "203.0.113.7"] })).toBe("address-header-repeated");
        expect(reasonOf(entry("unknown"))).toBe("address-header-invalid");
        expect(reasonOf(entry("203.0.113.7:443"))).toBe("address-header-invalid");
    });

    it("with the right secret only the entry point's own header is read - not x-real-ip, not x-forwarded-for", () => {
        expect(reasonOf(entry(null, SECRET, { "x-real-ip": "198.51.100.3", "x-forwarded-for": "198.51.100.1" }))).toBe("address-header-missing");
        expect(clientAddress(entry("203.0.113.7", SECRET, { "x-real-ip": "198.51.100.3", "x-forwarded-for": "198.51.100.1" }))).toBe("203.0.113.7");
    });

    it("the address of the connection plays no part - with the right secret either", () => {
        expect(clientAddress({ ...peer("10.9.8.7"), ...entry("203.0.113.7") })).toBe("203.0.113.7");
        expect(clientAddress(entry("203.0.113.7"))).toBe("203.0.113.7");      // no stamp at all
    });

    it("changing the secret without a gap: while both are configured, both are accepted - afterwards only the new one", () => {
        use({ trust: "entry-secret", secrets: [SECRET, PREVIOUS] });
        expect(clientAddress(entry("203.0.113.7", SECRET))).toBe("203.0.113.7");
        expect(clientAddress(entry("203.0.113.7", PREVIOUS))).toBe("203.0.113.7");
        expect(reasonOf(entry("203.0.113.7", "neither-of-the-two-0123456789-0123456789"))).toBe("secret-wrong");

        use({ trust: "entry-secret", secrets: [SECRET] });
        expect(reasonOf(entry("203.0.113.7", PREVIOUS))).toBe("secret-wrong");
    });

    it("an absurdly long secret header is refused without being compared", () => {
        expect(reasonOf(entry("203.0.113.7", "s".repeat(100000)))).toBe("secret-wrong");
    });
});

// ── what an error is, and what is said about it ──────────────────────────────

describe("no trustworthy address", () => {
    it("is 'the limit cannot be checked': the places that refuse for that refuse for this too", () => {
        let error: unknown;
        try { clientAddress({}); } catch (e) { error = e; }

        expect(error).toBeInstanceOf(ClientAddressUnavailableError);
        expect(error).toBeInstanceOf(RateLimitUnavailableError);
        expect((error as Error).name).toBe("ClientAddressUnavailableError");
        expect((error as Error).message).toBe("The client address cannot be determined: no-connection-address");
    });

    it("never yields an identifier: a thousand kinds of junk give a thousand errors", () => {
        const got = new Set<string>();
        for (let i = 0; i < 1000; i++) {
            got.add(reasonOf(peer(`junk-${i}-${Math.random()}`, { "x-forwarded-for": `198.51.100.${i % 250}` })));
        }
        expect([...got]).toEqual(["bad-connection-address"]);
    });

    it("ipLimitKey throws the same way and makes no key", () => {
        expect(() => ipLimitKey("email-signin:request:ip", {})).toThrow(ClientAddressUnavailableError);
        expect(ipLimitKey("email-signin:request:ip", peer("203.0.113.7"))).toEqual({ scope: "email-signin:request:ip", id: "203.0.113.7" });
    });

    it("settings that cannot be read are an error for every request, not a default", () => {
        config.throws = new Error("[env] CLIENT_IP_TRUST must be set in production");
        resetClientIpForTests();

        expect(reasonOf(peer("203.0.113.7"))).toBe("setup");
        expect(() => checkClientIpSetup()).toThrow("CLIENT_IP_TRUST must be set in production");
    });

    it("the log gets the kind of the failure - once a minute per kind - and never an address or a secret", () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.UTC(2026, 11, 5, 12, 0, 0));
        use({ trust: "entry-secret", secrets: [SECRET] });
        const attempt = (n: number) => reasonOf({ ...peer(`203.0.113.${n}`), [CLIENT_IP_HEADER]: `198.51.100.${n}`, [ENTRY_SECRET_HEADER]: `wrong-secret-${n}-0123456789-0123456789-01234` });

        for (let i = 1; i <= 50; i++) attempt(i);
        expect(logged).toHaveBeenCalledTimes(1);

        vi.setSystemTime(Date.UTC(2026, 11, 5, 12, 1, 0));
        attempt(51);
        expect(logged).toHaveBeenCalledTimes(2);

        const said = logged.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
        expect(said).toContain("[client-ip] the client address cannot be determined (secret-wrong");
        expect(said).toContain("49 more since the last line");
        for (const inside of ["203.0.113.", "198.51.100.", "wrong-secret", SECRET]) expect(said).not.toContain(inside);
    });

    it("a missing connection address says what to do about it", () => {
        reasonOf({});
        expect(logged.mock.calls[0].join(" ")).toContain("the app must be started through server.js (npm run dev / npm start)");
    });
});

describe("startedThroughServer", () => {
    const MARK = Symbol.for("movienest.server");
    afterEach(() => { delete (globalThis as unknown as Record<symbol, unknown>)[MARK]; });

    it("is true only when server.js has left its mark, with the same header name", () => {
        expect(startedThroughServer()).toBe(false);
        (globalThis as unknown as Record<symbol, unknown>)[MARK] = { peerAddressHeader: PEER_ADDRESS_HEADER };
        expect(startedThroughServer()).toBe(true);
        (globalThis as unknown as Record<symbol, unknown>)[MARK] = { peerAddressHeader: "x-something-else" };
        expect(startedThroughServer()).toBe(false);
    });
});
