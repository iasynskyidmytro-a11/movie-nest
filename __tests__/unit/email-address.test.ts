import { describe, it, expect } from "vitest";
import nodemailer from "nodemailer";
import { readEmailAddress } from "@/lib/email-address";
import { emailLimitKey } from "@/lib/email-limit-key";
import { asciiDomain, normalizeEmail } from "@/lib/utils";

// What counts as ONE plain address, and that it means the same mailbox to
// everybody who reads it afterwards: the identity of the account, the limit on
// emails, and the mail library, which decides where a message really goes.

/** Where the REAL mail library would deliver, given the address the way `lib/mailer.ts` gives it. Nothing is sent. */
async function recipientsOf(address: string): Promise<string[]> {
    const { envelope } = await nodemailer.createTransport({ jsonTransport: true })
        .sendMail({ from: "noreply@example.com", to: { name: "", address }, text: "x" });
    return envelope.to as string[];
}

const ORDINARY = [
    "user@example.com",
    "First.Last@Company.Example",
    "user+tag@example.com",
    "o'brien@example.com",
    "under_score-dash@sub.domain.example.co.uk",
    "1234567890@example.com",
    "!#$%&'*+/=?^_`{|}~-@example.com",
    "a@b.co",
    `${"x".repeat(64)}@example.com`,                  // the longest name there is
];

const INTERNATIONAL = [
    "user@тест.example",
    "user@xn--e1aybc.example",
    "user@müller.example",
    "user@faß.example",
    "пользователь@example.com",
    "用户@例子.example",
    "उपयोगकर्ता@उदाहरण.example",
    "jos\u00e9@example.com",
    "jose\u0301@example.com",                         // the accent as a character of its own
    `${"ж".repeat(32)}@example.com`,                 // 64 bytes
    `${"İ".repeat(21)}x@example.com`,                // 43 bytes, 64 in lower case
    `${"İ".repeat(21)}@${"x".repeat(60)}.${"x".repeat(60)}.${"x".repeat(60)}.example`,     // 254 in lower case
    "\u0646\u0627\u0645\u0647\u200c\u0627\u06cc@example.com",      // Persian, with the joiner its spelling needs
];

/** Each of them was, or could be, read as something else than the string says. */
const NOT_ONE_PLAIN_ADDRESS: Array<[string, unknown]> = [
    // Several recipients, a display name, a comment, a group - a mail header, not an address.
    ["a list",                               "alice+,bob@gmail.com"],
    ["a list with a semicolon",              "alice+;bob@gmail.com"],
    ["a list, the address first",            "bob@example.com,x.y"],
    ["two addresses",                        "alice@example.com,bob@example.com"],
    ["a display name, not closed",           "alice+<bob@gmail.com"],
    ["a display name",                       "alice<bob@example.com>"],
    ["angle brackets alone",                 "<bob@example.com>"],
    ["a closing bracket alone",              "bob@example.com>"],
    ["a group",                              "alice+:bob@gmail.com"],
    ["a group, closed",                      "x:bob@example.com;"],
    ["a comment behind the domain",          "bob@example.com(1)"],
    ["a comment in the name",                "bob(1)@example.com"],
    ["a comment in front",                   "(1)bob@example.com"],
    ["a quoted name",                        "\"bob\"@example.com"],
    ["a quoted address",                     "\"bob@example.com\""],
    ["a backslash",                          "bob\\@example.com"],
    // Two domains.
    ["two @",                                "alice@gmail.com@example.com"],
    ["a second domain in a comment",         "<alice@example.net(@example.com"],
    ["a full-width @",                       "alice\uff20example.net@example.com"],
    ["a full-width comma",                   "alice\uff0cbob@example.com"],
    // White space, control and invisible characters.
    ["a space",                              "a b@example.com"],
    ["a line break",                         "bob@example.com\r\nBcc: alice@example.com"],
    ["a line break before a label",          "bob@example.com\r\n.example.net"],
    ["a control character in the domain",    "bob@ex\u0001ample.com"],
    ["a control character at the end",       "bob@example.com\u0001"],
    ["an invisible character in the name",   "b\u200bob@example.com"],
    ["an invisible character in front",      "\u200bbob@example.com"],
    ["a change of direction in the name",    "bob\u202e@example.com"],
    ["half a character",                     "bob\ud800@example.com"],
    // Not a name, or not a domain a mailbox can be in.
    ["no name",                              "@example.com"],
    ["no domain",                            "bob@"],
    ["no @",                                 "not-an-email"],
    ["a dot in front",                       ".bob@example.com"],
    ["a dot at the end of the name",         "bob.@example.com"],
    ["two dots in the name",                 "b..ob@example.com"],
    ["two dots in the domain",               "bob@example..com"],
    ["a dot at the end of the domain",       "bob@example.com."],
    ["a domain of one label",                "bob@localhost"],
    ["a label that begins with a dash",      "bob@-example.com"],
    ["a label longer than 63",               `bob@${"x".repeat(64)}.com`],
    ["an IP address",                        "bob@127.0.0.1"],
    ["an IP address in full-width digits",   "bob@\uff11\uff12\uff17.0.0.1"],
    ["an IP address in brackets",            "bob@[127.0.0.1]"],
    ["a path behind the domain",             "bob@example.com/x.y"],
    ["a port",                               "bob@тест.example:25"],
    ["a name longer than 64",                `${"x".repeat(65)}@example.com`],
    ["a name of 33 letters, 66 bytes",       `${"ж".repeat(33)}@example.com`],
    ["longer than 254",                      `${"x".repeat(64)}@${"x".repeat(60)}.${"x".repeat(60)}.${"x".repeat(60)}.example`],
    ["longer than 254 as it is sent",        `${"x".repeat(64)}@${"ж".repeat(28)}.${"ж".repeat(28)}.${"ж".repeat(28)}.${"ж".repeat(28)}.${"ж".repeat(28)}.${"ж".repeat(28)}.example`],
    ["longer than 64 in lower case",         `${"İ".repeat(22)}@example.com`],
    ["longer than 64 in lower case, 64 as typed", `${"İ".repeat(32)}@example.com`],
    ["longer than 254 in lower case",        `${"İ".repeat(21)}@${"x".repeat(61)}.${"x".repeat(60)}.${"x".repeat(60)}.example`],
    ["xn-- with nothing that it stands for", "user@xn--a.example"],
    ["xn-- that cannot be decoded",          "user@xn--99999.example"],
    ["xn-- that reads as another domain",    "user@xn---e1aybc.example"],        // as "xn--e1aybc"
    ["xn-- of look-alike letters",           "user@xn--mail-uh0y.com"],           // "gmail" with a full-width "g"
    ["empty",                                ""],
    ["nothing",                              undefined],
    ["null",                                 null],
    ["a number",                             42],
    ["an array",                             ["bob@example.com"]],
    ["an object",                            { address: "bob@example.com" }],
];

describe("readEmailAddress", () => {
    it.each(ORDINARY)("an ordinary address is taken: %s", (address) => {
        const read = readEmailAddress(address);

        expect(read?.toLowerCase()).toBe(address.toLowerCase());
        expect(read?.split("@")[0]).toBe(address.split("@")[0]);          // the name stays as typed
    });

    it.each(INTERNATIONAL)("an international address is taken: %s", (address) => {
        expect(readEmailAddress(address)).not.toBeNull();
    });

    it.each(NOT_ONE_PLAIN_ADDRESS)("refused: %s", (_what, value) => {
        expect(readEmailAddress(value)).toBeNull();
    });

    it("the spaces around it are not part of the address", () => {
        expect(readEmailAddress("  user@example.com \n")).toBe("user@example.com");
    });

    it("the domain comes back in its readable form, however it was typed", () => {
        for (const typed of ["user@тест.example", "user@ТЕСТ.example", "user@xn--e1aybc.example", "user@XN--E1AYBC.Example"]) {
            expect(readEmailAddress(typed)).toBe("user@тест.example");
        }
        expect(readEmailAddress("user@ｇmail.com")).toBe("user@gmail.com");
        expect(readEmailAddress("user@exam\u200bple.com")).toBe("user@example.com");
    });

    it("what it gives back reads as itself", () => {
        for (const address of [...ORDINARY, ...INTERNATIONAL]) {
            const read = readEmailAddress(address)!;
            expect(readEmailAddress(read)).toBe(read);
        }
    });
});

describe("the identity of the account and the real recipient are the same mailbox", () => {
    it.each([...ORDINARY, ...INTERNATIONAL])("%s", async (typed) => {
        const address = readEmailAddress(typed)!.toLowerCase();           // as it is stored and mailed

        const recipients = await recipientsOf(address);

        expect(recipients).toHaveLength(1);
        const at = recipients[0].lastIndexOf("@");
        expect(`${recipients[0].slice(0, at)}@${asciiDomain(recipients[0].slice(at + 1))}`).toBe(normalizeEmail(typed));
    });

    it.each(["alice+news@gmail.com", "a.l.ice@gmail.com", "Alice+a+b@GoogleMail.com"])("Gmail, whose tag and dots do not matter: %s goes out as typed", async (typed) => {
        const address = readEmailAddress(typed)!.toLowerCase();

        expect(await recipientsOf(address)).toEqual([typed.toLowerCase()]);
        expect(normalizeEmail(typed)).toBe("alice@gmail.com");
    });
});

describe("one mailbox has one identity and one limit, however it is written", () => {
    it.each([
        ["an international domain", "user@xn--e1aybc.example", ["user@тест.example", "USER@Тест.Example", "user@xn--e1aybc.example", "user@те\u200bст.example", "user@те\u00adст.example"]],
        ["Gmail in look-alike letters", "alice@gmail.com", ["alice@gmail.com", "a.lice+x@ｇｍａｉｌ.com", "alice+y@g\u200bmail.com", "alice@ｇooglemail.com"]],
    ])("%s", (_what, identity, spellings) => {
        for (const typed of spellings) {
            const address = readEmailAddress(typed)!;
            expect(normalizeEmail(address)).toBe(identity);
            expect(emailLimitKey(address)).toBe(identity);
        }
    });

    it("an accent in one character and in two: whether that is one mailbox is for its mail server to say, so they are two accounts, each gets its own mail - and they share the limit", async () => {
        const [one, two] = ["jos\u00e9@example.com", "jose\u0301@example.com"];

        expect([readEmailAddress(one), readEmailAddress(two)]).toEqual([one, two]);
        expect([await recipientsOf(one), await recipientsOf(two)]).toEqual([[one], [two]]);
        expect(normalizeEmail(one)).not.toBe(normalizeEmail(two));
        expect(emailLimitKey(one)).toBe(emailLimitKey(two));
    });

    it("different domains stay different: ß is not ss", () => {
        expect(normalizeEmail("user@faß.example")).not.toBe(normalizeEmail("user@fass.example"));
    });
});

describe("normalizeEmail", () => {
    it.each([
        ["John.Doe+x@gmail.com",      "johndoe@gmail.com"],
        ["john.doe@googlemail.com",   "johndoe@gmail.com"],
        ["  User+Tag@Example.COM ",   "user+tag@example.com"],
    ])("as before: %s -> %s", (typed, identity) => {
        expect(normalizeEmail(typed)).toBe(identity);
    });

    it("the domain is what stands behind the LAST @", () => {
        expect(normalizeEmail("alice@gmail.com@example.com")).toBe("alice@gmail.com@example.com");
    });

    it("a Gmail address that is only a tag is not folded into an empty name", () => {
        expect(normalizeEmail("+one@gmail.com")).toBe("+one@gmail.com");
        expect(normalizeEmail("+two@gmail.com")).not.toBe(normalizeEmail("+one@gmail.com"));
    });
});
