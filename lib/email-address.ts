import { domainToUnicode } from "url";
import { asciiDomain } from "@/lib/utils";

// One character of the name before the "@", as RFC 5322 (dot-atom) and
// RFC 6531 (international addresses) allow it: any script, but no space, no
// character with a meaning of its own in a mail header - a comma makes a list,
// "<" a display name, "(" a comment - and nothing invisible, except the two
// joiners that some scripts need.
const CHARACTER = String.raw`(?:[^\s"(),.:;<>@[\\\]\p{Cc}\p{Cf}\p{Cs}]|[\u200c\u200d])`;
const NAME = new RegExp(String.raw`^${CHARACTER}+(?:\.${CHARACTER}+)*$`, "u");

// A host name in its ASCII form (RFC 5321, 4.1.2). Not an IP address: a
// domain that ends in a number is one.
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_NAME = new RegExp(String.raw`^(?:${LABEL}\.)+(?!\d+$)${LABEL}$`);

// RFC 5321, 4.5.3.1. Bytes as they are sent, not characters: one letter of
// another script takes two or more, the domain goes out as `xn--...`, and the
// name in lower case, in which a few letters ("İ") are longer.
const MAX_NAME_BYTES    = 64;
const MAX_ADDRESS_BYTES = 254;

/**
 * ONE plain email address typed by a person, or null for anything else.
 *
 * The mail library reads what it is given as a mail header: a list, a display
 * name, a comment. A string that is more than a plain address could therefore
 * be counted and stored as one mailbox and delivered to another. So what a
 * person types passes here BEFORE it is normalized, looked up, counted by a
 * limit per address or mailed; what comes out means the same mailbox to
 * `normalizeEmail` and to the library (`__tests__/unit/email-address.test.ts`
 * asks both). The address that Google gives does not pass here: what protects
 * its mail is the address object in `sendEmail()` (`lib/mailer.ts`).
 *
 * The name stays as typed, its Unicode form included: only the mail server of
 * the domain may say that two spellings are one mailbox (RFC 5321, 2.3.11). The
 * domain is given back in its readable form (`xn--...` decoded, look-alike
 * spellings of the same domain folded).
 */
export function readEmailAddress(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const typed = raw.trim();
    const at = typed.lastIndexOf("@");
    const name = typed.slice(0, Math.max(at, 0));
    const nameAsSent = name.toLowerCase();
    if (Buffer.byteLength(nameAsSent) > MAX_NAME_BYTES) return null;
    // The second form catches full-width and other look-alikes of the
    // characters that have a meaning: mail software may turn them into those.
    if (!NAME.test(name) || !NAME.test(name.normalize("NFKC"))) return null;

    const domain = asciiDomain(typed.slice(at + 1));
    if (Buffer.byteLength(`${nameAsSent}@${domain}`) > MAX_ADDRESS_BYTES || !HOST_NAME.test(domain)) return null;

    // Node.js does not refuse an `xn--...` that is not valid: it comes back
    // undecoded, or decoded into the text of another domain.
    const readable = domainToUnicode(domain);
    if (/(?:^|\.)xn--/.test(readable) || asciiDomain(readable) !== domain) return null;
    return `${name}@${readable}`;
}
