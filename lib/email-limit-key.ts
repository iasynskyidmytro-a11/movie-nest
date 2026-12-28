import { normalizeEmail } from "@/lib/utils";

/**
 * The form of an email address the REQUEST LIMITS count under - and nothing
 * else. It never finds, creates or links an account: who an address belongs
 * to is decided by `normalizeEmail` alone (`lib/utils.ts`).
 *
 * Several providers deliver `name+anything@...` to `name@...`, so a
 * per-address limit would let one mailbox receive any number of emails
 * (`name+1@`, `name+2@`, ... - five each). The tag is dropped ONLY for
 * providers whose own documentation says such an address reaches the same
 * mailbox; elsewhere `+` may belong to a different person's address, and
 * folding it would make two people share one limit:
 *
 *  - Gmail (`gmail.com`, `googlemail.com`): the tag and the dots do not
 *    matter ("Dots don't matter in Gmail addresses", Gmail Help; the Gmail
 *    blog on `+`). `normalizeEmail` already folds both; nothing is added here.
 *  - Proton (`proton.me`, `protonmail.com`, `pm.me`): "+aliases" reach the
 *    same inbox without set-up ("Email addresses and aliases", Proton
 *    support). Dots are NOT folded.
 *  - Fastmail (`fastmail.com`, `fastmail.fm`): "Plus addressing and
 *    subdomain addressing" (Fastmail help). Only the `+` form is folded.
 *
 * Not here, as no statement of the provider itself was found: Outlook.com /
 * Hotmail / Live (Microsoft documents plus addressing only for Exchange
 * Online business domains, which a name cannot reveal), iCloud, Yahoo; nor
 * can any rule cover a catch-all domain. For those the limit per network
 * address applies.
 *
 * A wrong entry here cannot let anybody in or merge two accounts; at worst
 * two addresses share a limit.
 */
const PLUS_TAG_DOMAINS: ReadonlySet<string> = new Set([
    "proton.me", "protonmail.com", "pm.me",
    "fastmail.com", "fastmail.fm",
]);

export function emailLimitKey(raw: string): string {
    // Never finer than the account's own form: lower case, and for Gmail
    // the tag and the dots already gone. An accented letter in one character
    // or in two (NFC, NFD) is one limit, although not one account: a mail
    // server is advised to take both for the same mailbox (RFC 6530, 10.1).
    const normalized = normalizeEmail(raw).normalize("NFC");
    const at = normalized.lastIndexOf("@");
    if (at <= 0) return normalized;

    const local  = normalized.slice(0, at);
    const domain = normalized.slice(at + 1);
    if (!PLUS_TAG_DOMAINS.has(domain)) return normalized;

    const plus = local.indexOf("+");
    // "+tag@..." has no name in front of the tag: left as it is.
    if (plus <= 0) return normalized;
    return `${local.slice(0, plus)}@${domain}`;
}
