import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { emailLimitKey } from "@/lib/email-limit-key";
import { normalizeEmail } from "@/lib/utils";

// The form of an address the request limits count under. It folds
// `name+tag@` into `name@` only where the mail provider itself says the two
// are one mailbox - and it is never how an account is found.

describe("emailLimitKey - Gmail (the rule the accounts already use)", () => {
    it.each([
        ["John.Doe@gmail.com",            "johndoe@gmail.com"],
        ["johndoe+news@gmail.com",        "johndoe@gmail.com"],
        ["j.o.h.n.d.o.e+a+b@GMAIL.com",   "johndoe@gmail.com"],
        ["johndoe@googlemail.com",        "johndoe@gmail.com"],
        ["John.Doe+x@googlemail.com",     "johndoe@gmail.com"],
        ["  johndoe@gmail.com  ",         "johndoe@gmail.com"],
    ])("%s -> %s", (typed, key) => {
        expect(emailLimitKey(typed)).toBe(key);
    });

    it("is exactly what normalizeEmail gives - nothing is added for Gmail", () => {
        for (const typed of ["John.Doe@gmail.com", "johndoe+news@gmail.com", "a.b.c+d@googlemail.com", "x@gmail.com"]) {
            expect(emailLimitKey(typed)).toBe(normalizeEmail(typed));
        }
    });
});

describe("emailLimitKey - providers that document `name+tag@` as the mailbox of `name@`", () => {
    it.each([
        ["person+shop@proton.me",          "person@proton.me"],
        ["Person+Shop@Proton.Me",          "person@proton.me"],
        ["person+a+b@protonmail.com",      "person@protonmail.com"],
        ["person+1@pm.me",                 "person@pm.me"],
        ["person+lists@fastmail.com",      "person@fastmail.com"],
        ["person+lists@fastmail.fm",       "person@fastmail.fm"],
    ])("%s -> %s", (typed, key) => {
        expect(emailLimitKey(typed)).toBe(key);
    });

    it("every spelling of one mailbox gets one key", () => {
        const keys = new Set(Array.from({ length: 50 }, (_unused, i) => emailLimitKey(`victim+${i}@proton.me`)));
        keys.add(emailLimitKey("victim@proton.me"));
        keys.add(emailLimitKey("VICTIM+anything.at.all@proton.me"));

        expect([...keys]).toEqual(["victim@proton.me"]);
    });

    it("only the tag is dropped - dots stay (they are part of the name there)", () => {
        expect(emailLimitKey("per.son+tag@proton.me")).toBe("per.son@proton.me");
        expect(emailLimitKey("per.son@proton.me")).not.toBe(emailLimitKey("person@proton.me"));
        expect(emailLimitKey("per.son@fastmail.com")).not.toBe(emailLimitKey("person@fastmail.com"));
    });

    it("the three Proton domains are three different mailboxes", () => {
        expect(new Set([emailLimitKey("a@proton.me"), emailLimitKey("a@protonmail.com"), emailLimitKey("a@pm.me")]).size).toBe(3);
    });
});

describe("emailLimitKey - everywhere else `+` is an ordinary character", () => {
    it.each([
        "person+tag@outlook.com",
        "person+tag@hotmail.com",
        "person+tag@live.com",
        "person+tag@icloud.com",
        "person+tag@yahoo.com",
        "person+tag@company.example",
        "person+tag@sub.proton.me.example",      // only the exact domain counts
        "person+tag@notproton.me",
        "person+tag@fastmail.com.example",
    ])("%s is left as it is: two such addresses may belong to two people", (typed) => {
        expect(emailLimitKey(typed)).toBe(typed);
        expect(emailLimitKey(typed)).not.toBe(emailLimitKey(typed.replace("+tag", "")));
    });

    it("only lower case and outer spaces are taken off", () => {
        expect(emailLimitKey("  Person+Tag@Outlook.COM ")).toBe("person+tag@outlook.com");
        expect(emailLimitKey("First.Last@Company.Example")).toBe("first.last@company.example");
    });
});

describe("emailLimitKey - two people never get one key by mistake", () => {
    it("different names stay different, with and without a tag", () => {
        const people = ["anna@proton.me", "annab@proton.me", "anna.b@proton.me", "anna-b@proton.me", "anna_b@proton.me", "bob@proton.me", "anna@fastmail.com", "anna@gmail.com"];
        const keys = people.map((address) => emailLimitKey(address));

        expect(new Set(keys).size).toBe(people.length);
        // ...and a tag never moves an address onto somebody else's key.
        for (const address of people) {
            expect(emailLimitKey(address.replace("@", "+zzz@"))).toBe(emailLimitKey(address));
        }
    });

    it("the tag begins at the FIRST plus: what follows cannot name another mailbox", () => {
        expect(emailLimitKey("anna+bob@proton.me")).toBe("anna@proton.me");
        expect(emailLimitKey("anna+bob+carl@proton.me")).toBe("anna@proton.me");
        expect(emailLimitKey("anna+@proton.me")).toBe("anna@proton.me");
    });

    it("an address that is only a tag is not folded into an empty name", () => {
        expect(emailLimitKey("+tag@proton.me")).toBe("+tag@proton.me");
    });

    it("what is not an address comes back as normalizeEmail leaves it - never an exception", () => {
        for (const junk of ["", "   ", "no-at-sign", "@proton.me", "a@", "a@@proton.me", "a+b"]) {
            expect(() => emailLimitKey(junk)).not.toThrow();
        }
        expect(emailLimitKey("no-at-sign")).toBe("no-at-sign");
        expect(emailLimitKey("@proton.me")).toBe("@proton.me");
    });
});

describe("the account's own form of an address is not touched", () => {
    it("normalizeEmail still keeps the tag everywhere but Gmail", () => {
        expect(normalizeEmail("person+shop@proton.me")).toBe("person+shop@proton.me");
        expect(normalizeEmail("person+lists@fastmail.com")).toBe("person+lists@fastmail.com");
        expect(normalizeEmail("person+tag@outlook.com")).toBe("person+tag@outlook.com");
        expect(normalizeEmail("John.Doe+x@gmail.com")).toBe("johndoe@gmail.com");
    });

    it("the limit key is used by the request limits only - not where an account is found, created or linked", () => {
        // Without comments.
        const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
        const sources: string[] = [];
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true })) {
                const file = `${dir}/${entry.name}`;
                if (entry.isDirectory()) walk(file);
                else if (/\.(ts|tsx)$/.test(entry.name)) sources.push(file);
            }
        };
        for (const dir of ["app", "lib", "components"]) walk(dir);

        const users = sources.filter((file) => /\bemailLimitKey\b/.test(read(file)) && file !== "lib/email-limit-key.ts").sort();

        expect(users).toEqual(["app/api/account/delete/request/route.ts", "app/api/email-signin/request/route.ts"]);
        // In both it is only ever the `id` of a limit.
        for (const file of users) {
            for (const use of read(file).match(/.*\bemailLimitKey\(.*/g)!) expect(use).toMatch(/scope:\s*"[a-z:-]+",\s*id:\s*emailLimitKey\(/);
        }
        // The module that owns the accounts does not know it.
        for (const file of ["lib/auth/email-signin.ts", "lib/auth.ts", "lib/utils.ts"]) expect(read(file)).not.toMatch(/emailLimitKey/);
    });
});
