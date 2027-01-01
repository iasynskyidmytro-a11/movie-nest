import { createRequire } from "node:module";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import ts from "typescript";
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import { codeOf, readSource, sourceFiles } from "../helpers/source-code";
import { jsonRequest, signedInAs } from "../helpers/route-call";

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
    prisma: {
        userMedia:       { findMany: vi.fn() },
        mediaItem:       { findUnique: vi.fn() },
        movieCollection: { findUnique: vi.fn() },
        person:          { findUnique: vi.fn(), upsert: vi.fn() },
        personCredit:    { upsert: vi.fn() },
        $queryRaw:       vi.fn(),
    },
}));
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: async () => null }));

import { GET as getCollection } from "@/app/api/collections/[id]/route";
import { GET as getMedia } from "@/app/api/media/[mediaType]/[tmdbId]/route";
import { GET as getRecommendations } from "@/app/api/media/[mediaType]/[tmdbId]/recommendations/route";
import { GET as getLibrary } from "@/app/api/movies/route";
import { GET as getPerson } from "@/app/api/people/[id]/route";
import { syncPeopleCreditsForMediaItem } from "@/lib/media-item-service";
import { searchWithFallback } from "@/lib/media-search";
import { prisma } from "@/lib/prisma";

/**
 * What the server may write into its log.
 *
 * The first part reads the source: every VALUE that a line of the log is made
 * of has to be on the list below. A new line with a value of its own fails
 * here, and whoever adds the value to the list answers for it: it may not hold
 * the text of an error, anything a person typed, an address, a name, a token or
 * the value of a setting. An error goes through `logError` or `errorKind`.
 *
 * The second part runs the code with made-up secrets, each with FAKE in it.
 */

/** Calls whose result is a kind or a code whatever they are given, and the files that declare them. */
const KINDS: Record<string, string[]> = {
    "errorKind(err)": ["lib/error-kind.ts", "server.js"],
    "storeErrorKind(err)": ["lib/rate-limit.ts"],
    "describeMailFailure(err).text": ["lib/mailer.ts"],
};

/**
 * Every other value is safe in its own file only, because there it is known what
 * it is. A name says nothing: `id` is the number of a franchise in one route and
 * the id of a session in another. A number or a type out of an address is on the
 * list where the route has checked it before the line: "in the address" below.
 */
const IN_FILE: Record<string, string[]> = {
    // The text of `describeMailFailure`.
    "app/api/account/delete/request/route.ts": ["failure.text"],
    // One of the outcomes that `deletionAfterError` names.
    "app/api/account/delete/route.ts": ["deletion"],
    "app/api/collections/[id]/route.ts": ["id"],
    // The kind of the error, or the time limit.
    "app/api/health/route.ts": ["what"],
    "app/api/media/[mediaType]/[tmdbId]/recommendations/route.ts": ["mediaType", "tmdbId"],
    "app/api/media/[mediaType]/[tmdbId]/route.ts": ["mediaType", "tmdbId"],
    // A checked year, one of two words.
    "app/api/movies/top-by-year/route.ts": ["year", "sort"],
    "app/api/people/[id]/route.ts": ["tmdbPersonId"],
    "instrumentation.ts": [
        // Names of images, written in the code.
        "missingImages", "missingInGuide",
        // The id of a commit or the number of the build, in a closed form: `app-version.test.ts`.
        "version",
        // One of METHODS, the pattern of the route, its kind, a number.
        "method", "context.routePath", "context.routeType", 'digest ? `, digest ${digest}` : ""', "digest",
    ],
    // The code of NextAuth, a word of OAUTH_REFUSAL.
    "lib/auth.ts": ["code", 'refusal ? ` ${refusal}` : ""', "refusal"],
    "lib/auth/email-signin.ts": [
        // The text of `describeMailFailure`.
        "failure.text",
        // Development only: `mail-log-safety.test.ts` holds the condition.
        "issued.email", "issued.code",
    ],
    // One of `ClientAddressFailure`, the words for it, a count.
    "lib/client-ip.ts": ["reason", 'HINTS[reason] ? ` - ${HINTS[reason]}` : ""', "HINTS[reason]", 'seen && seen.since > 0 ? ` (${seen.since} more since the last line)` : ""', "seen.since"],
    // A method of the client or "the engine": `create-prisma-client.test.ts`.
    "lib/create-prisma-client.ts": ["call"],
    // The name of a variable.
    "lib/env.ts": ["name"],
    // The logger itself: `log-error.test.ts`.
    "lib/log-error.ts": ["where", "err", "describe(details)"],
    "lib/mail-budget.ts": ["count", "limit", "windowEndsAt.toISOString()", "new Date(usedUpQuietUntil).toISOString()"],
    // The id that the mail library made up for the message.
    "lib/mailer.ts": ["sent.messageId"],
    "lib/media-item-service.ts": [
        // The title that the caller names, and the columns of its row.
        "mediaType", "tmdbId", "mediaItem.mediaType", "mediaItem.tmdbId", "before.mediaType", "before.tmdbId",
        // Numbers out of an answer of TMDb: `parseCollectionJson` checks the first, and "a person in an answer of TMDb" below holds the second.
        "collectionId", "e.tmdbPersonId",
    ],
    "lib/monitoring/collector.ts": [
        // The text of a repeated line, which `mayWriteLine` and `logError` were given: "a line that stands for many" below. A count.
        "line", "minutes",
        // What `printableError` made of an error; `problem`: that, or fixed words with a number. A step of the daily work, in fixed words.
        "reason", "problem", "step", "CHORE_TRIES",
    ],
    "lib/monitoring/notices.ts": [
        // Fixed words, or a `step` of the collector. What a channel says of its failure, or `reasonOf`: "what is told outside" below.
        "what", "problem",
    ],
    // The name of a variable, fixed words.
    "lib/monitoring/start.ts": ["name", "WITHOUT[name]"],
    "lib/movie-collection-service.ts": ["collectionId"],
    "lib/person-cache.ts": ["tmdbPersonId", "keptTotal", "originalTotal"],
    "lib/ranking-service.ts": ["mediaType", "tmdbId"],
    "lib/rate-limit-postgres.ts": ["ROWS_WARNING_THRESHOLD"],
    "lib/rate-limit.ts": ["seconds", "outage.refused"],
    "lib/tmdb.ts": ["reason", "pathOf(endpoint)", "attempt + 1", "MAX_RETRIES", "Math.round(pauseMs)"],
    "server.js": [
        // Fixed words around a checked port or a kind: `server.test.ts`.
        "listenErrorMessage(err, options.port)", "startErrorMessage(err, fs.existsSync(buildId))", "mode", "place",
        // Development only.
        "err",
    ],
};

/**
 * Values in the text of a `SettingError`, or of the `StartError` of server.js:
 * the errors whose text is printed as it is. Any other file has fixed words only.
 */
const IN_SETTINGS: Record<string, string[]> = {
    "lib/env.ts": [
        // Names of variables: "the names of variables are written in the code" below.
        "name", 'set.join(" and ")', 'set.length > 1 ? "are" : "is"',
        // Limits and allowed values, constants of the file.
        "RATE_LIMIT_KEY_SECRET_MIN_LENGTH", "TRUSTED_ENTRY_SECRET_MIN_LENGTH", "MAX_TRUSTED_PROXY_ENTRIES",
        'TRUSTED_PROXY_HEADERS.map((h) => `"${h}"`).join(", ")', "h",
        'raw === undefined ? "it is not set" : "it has another value"',
        // One of TRUST_NAMES, checked before.
        "trust",
    ],
    // The number of an entry, of an argument.
    "lib/client-ip.ts": ["index + 1"],
    "server.js": ["i + 1", "options.port !== undefined ? 'the value of -p / --port' : 'PORT'"],
};

/** Read by the guard at the place of the call alone, so they may have no other name and may not be handed on. */
const GUARDED = ["SettingError", "StartError", "logError", "mayWriteLine"];

/**
 * What the monitoring puts repetitions together by, and stores: the third argument
 * of `logError`, or the first when there is no third. Fixed words, so that a title
 * or a person does not make an incident of its own. These few values are fixed
 * words as well: each is one of a closed list.
 */
const IN_OPERATION: Record<string, string[]> = {
    "app/api/account/delete/route.ts": ["deletion"],
    "instrumentation.ts": ["method", "context.routePath", "context.routeType"],
    "lib/auth.ts": ["code", 'refusal ? ` ${refusal}` : ""', "refusal"],
};

const isBrowserFile = (file: string) =>
    /^\s*["']use client["']/.test(readSource(file)) || ["lib/library-actions.tsx", "lib/media-status-store.ts"].includes(file);
const serverFiles = [...["app", "lib", "components"].flatMap(sourceFiles).filter((file) => !isBrowserFile(file)), "instrumentation.ts", "proxy.ts", "server.js"];

/** The values of a text: what is not a fixed word of the source. A condition counts whole, and so does what is inside it. */
function valuesOf(node: ts.Node, source: ts.SourceFile): string[] {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [];
    if (ts.isParenthesizedExpression(node)) return valuesOf(node.expression, source);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && [node.left, node.right].some((side) => ts.isStringLiteral(side) || ts.isTemplateExpression(side))) {
        return [...valuesOf(node.left, source), ...valuesOf(node.right, source)];
    }
    if (ts.isTemplateExpression(node)) return node.templateSpans.flatMap((span) => valuesOf(span.expression, source));
    const inside: string[] = [];
    const look = (child: ts.Node) => { if (ts.isTemplateExpression(child)) inside.push(...valuesOf(child, source)); else ts.forEachChild(child, look); };
    ts.forEachChild(node, look);
    return [node.getText(source).replace(/\s+/g, " "), ...inside];
}

type Found = { file: string; value: string };

/** What a file writes into the log, what it puts into the text of a setting's error, and every other use of the console. */
function read(file: string, text = readSource(file)) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const logged: Found[] = [], operations: Found[] = [], settings: Found[] = [], other: Found[] = [], handedOn: Found[] = [];
    let lines = 0;
    const found = (list: Found[], nodes: readonly ts.Node[]) => list.push(...nodes.flatMap((node) => valuesOf(node, source)).map((value) => ({ file, value })));
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
            const called = node.expression.getText(source);
            if (/^console\.\w+$/.test(called)) {
                lines++;
                found(logged, node.arguments);
                node.arguments.forEach(visit);
                return;
            }
            if (called === "logError") {
                lines++;
                found(logged, node.arguments.slice(0, 1));
                found(operations, [node.arguments[2] ?? node.arguments[0]]);
            }
            // The text comes back in the line that stands for many.
            if (called === "mayWriteLine") found(logged, node.arguments);
        }
        if (ts.isNewExpression(node) && ["SettingError", "StartError"].includes(node.expression.getText(source))) found(settings, node.arguments ?? []);
        if (ts.isIdentifier(node) && GUARDED.includes(node.text) && !isPlainUse(node)) handedOn.push({ file, value: node.parent.getText(source) });
        if (ts.isIdentifier(node) && node.text === "console") other.push({ file, value: node.parent.parent.getText(source) });
        if (ts.isPropertyAccessExpression(node) && /^process\.(stdout|stderr)$/.test(node.getText(source))) other.push({ file, value: node.getText(source) });
        ts.forEachChild(node, visit);
    };
    visit(source);
    return { logged, operations, settings, other, handedOn, lines };
}

/** Declared, imported under its own name, called, made with `new`, or compared with `instanceof`. */
function isPlainUse(node: ts.Identifier): boolean {
    const { parent } = node;
    if (ts.isClassDeclaration(parent) || ts.isFunctionDeclaration(parent)) return true;
    if (ts.isImportSpecifier(parent) || ts.isBindingElement(parent)) return parent.propertyName === undefined;
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.expression === node;
    return ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword;
}

/** The first argument of every call of these functions in a file. */
function firstArguments(file: string, functions: string[]): ts.Expression[] {
    const source = ts.createSourceFile(file, readSource(file), ts.ScriptTarget.Latest, true);
    const found: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && functions.includes(node.expression.text)) found.push(node.arguments[0]);
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

const refused = ({ logged }: ReturnType<typeof read>) => logged.filter(({ file, value }) => !Object.hasOwn(KINDS, value) && !IN_FILE[file]?.includes(value));
const notFixed = ({ operations }: ReturnType<typeof read>) => operations.filter(({ file, value }) => !IN_OPERATION[file]?.includes(value));

describe("the source: what a line of the server's log is made of", () => {
    const all = serverFiles.map((file) => read(file));

    it("only values that are on the list, in the API, the pages, the modules, the proxy and the start", () => {
        expect(all.reduce((sum, { lines }) => sum + lines, 0)).toBeGreaterThan(80);
        expect(all.flatMap(refused)).toEqual([]);
    });

    it("a line that stands for many, and an incident, are named in fixed words: no number of a title, a person or a franchise", () => {
        expect(all.flatMap(notFixed)).toEqual([]);
        const inUse = new Set(all.flatMap(({ operations }) => operations.map(({ file, value }) => `${file}: ${value}`)));
        expect(Object.entries(IN_OPERATION).flatMap(([file, values]) => values.map((value) => `${file}: ${value}`)).filter((entry) => !inUse.has(entry))).toEqual([]);
    });

    it("what may be printed in every file is made by our own functions: no other file declares one of their names", () => {
        for (const [call, files] of Object.entries(KINDS)) {
            const name = call.slice(0, call.indexOf("("));
            const declares = new RegExp(`\\b(?:function|const|let|var|as)\\s+${name}\\b`);

            expect(serverFiles.filter((file) => declares.test(codeOf(file))), name).toEqual(files);
        }
    });

    it("the list holds nothing that is no longer there", () => {
        const inUse = new Set(all.flatMap(({ logged }) => logged.map(({ file, value }) => `${file}: ${value}`)));
        const listed = Object.entries(IN_FILE).flatMap(([file, values]) => values.map((value) => `${file}: ${value}`));

        expect(listed.filter((entry) => !inUse.has(entry))).toEqual([]);
    });

    it("the text of a wrong setting is made of names, limits and allowed values, never of what was found", () => {
        const settings = all.flatMap((file) => file.settings);

        expect(settings.length).toBeGreaterThan(0);
        expect(settings.filter(({ file, value }) => !IN_SETTINGS[file]?.includes(value))).toEqual([]);
        expect(Object.entries(IN_SETTINGS).flatMap(([file, values]) => values.filter((value) => !settings.some((used) => used.file === file && used.value === value)))).toEqual([]);
    });

    it("the names of variables are written in the code, wherever one is handed to a function that puts it into such a text", () => {
        const names = firstArguments("lib/env.ts", ["required", "requiredInProd", "entrySecret"]);
        const pairs = firstArguments("lib/env.ts", ["foreign"]).flatMap((list) => (ts.isArrayLiteralExpression(list) ? [...list.elements] : [list]));

        expect(names.length).toBeGreaterThan(10);
        expect(pairs.length).toBeGreaterThan(5);
        for (const name of [...names, ...pairs.map((pair) => (ts.isArrayLiteralExpression(pair) ? pair.elements[0] : pair))]) {
            expect(ts.isStringLiteral(name) && /^[A-Z][A-Z_]+$/.test(name.text), name.getText()).toBe(true);
        }
    });

    it("nobody goes round it: no other name, no subclass, and the mark that lets a text through is written in one file", () => {
        expect(all.flatMap(({ handedOn }) => handedOn)).toEqual([]);
        expect(serverFiles.filter((file) => readSource(file).includes("movienest.settingError"))).toEqual(["lib/setting-error.ts"]);
    });

    it("the path of a request to TMDb is made of fixed words, the type and the number of a title, a person or a franchise", () => {
        const endpoints = firstArguments("lib/tmdb.ts", ["tmdbFetch"]);
        const beforeTheQuery = endpoints.flatMap((endpoint) => {
            if (!ts.isTemplateExpression(endpoint)) return ts.isStringLiteralLike(endpoint) ? [] : [endpoint.getText()];
            const values: string[] = [];
            let text = endpoint.head.text;
            for (const span of endpoint.templateSpans) {
                if (text.includes("?")) break;
                values.push(span.expression.getText());
                text += span.literal.text;
            }
            return values;
        });

        expect(endpoints.length).toBeGreaterThan(12);
        expect([...new Set(beforeTheQuery)].sort()).toEqual(["collectionId", "mediaType", "tmdbId", "tmdbPersonId"]);
    });

    it("the image optimizer is off: `/_next/image` would print the address that a visitor gives it", () => {
        const config = createRequire(import.meta.url)("../../next.config.js") as (phase: string) => NextConfig;

        for (const phase of [PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER]) expect(config(phase).images?.unoptimized).toBe(true);
    });

    it("the app has no Server Action: `server.js` refuses every call of one, because Next.js would print it", () => {
        const files = ["app", "components", "contexts", "hooks", "lib"].flatMap(sourceFiles);

        expect(files.filter((file) => /["']use server["']/.test(codeOf(file)))).toEqual([]);
    });

    it("nothing reaches the log past those calls: the console is handed on in server.js alone, as the log of its own fixed lines", () => {
        expect(all.flatMap(({ other }) => other)).toEqual([
            { file: "server.js", value: "log = console.error" },
            { file: "server.js", value: "log = console.log" },
        ]);
    });

    // The guard itself.
    it.each([
        ["an error",                        "console.error('failed:', err);"],
        ["its text",                        "console.warn(`failed: ${err.message}`);"],
        ["its text in a variable",          "const msg = String(err); console.warn(`failed: ${msg}`);"],
        ["its text beside its kind",        "console.error(`failed: ${errorKind(err)}`, err.stack);"],
        ["a value inside a condition",      "console.error(`failed ${ok ? `for ${user.email}` : ''}`);"],
        ["a value added to a text",         "console.error('failed: ' + query);"],
        ["the place of `logError`",         "logError(`search for ${query} failed`, err);"],
        ["a whole address of TMDb",         "console.warn(`failed on ${endpoint}`);"],
        ["a value in a line that is counted", "mayWriteLine(`failed on ${endpoint}`);"],
    ])("a line with %s is found", (_what, code) => {
        expect(refused(read("lib/made-up.ts", code))).not.toEqual([]);
    });

    it.each([
        ["in the place of the error, without a name for the operation", "logError(`title ${tmdbId} failed`, err);"],
        ["in the name for the operation",                               "logError('failed', err, `title ${tmdbId}`);"],
    ])("a number %s is found", (_what, code) => {
        expect(notFixed(read("lib/ranking-service.ts", code))).toHaveLength(1);
        expect(notFixed(read("lib/ranking-service.ts", "logError(`title ${tmdbId} failed`, err, 'a title failed');"))).toEqual([]);
    });

    // Each of them is on the list of another file. The session route takes the id of a session from its address.
    it.each(["id", "mediaType", "tmdbId", "tmdbPersonId", "collectionId", "mediaItem.mediaType", "mediaItem.tmdbId", "e.tmdbPersonId", "failure.text"])(
        "`%s` is refused in a file that is not listed with it",
        (value) => {
            expect(Object.values(IN_FILE).flat()).toContain(value);
            for (const file of ["app/api/account/sessions/[id]/route.ts", "lib/made-up.ts"]) {
                expect(refused(read(file, `logError(\`not ended: \${${value}}\`, err);`))).toEqual([{ file, value }]);
                expect(refused(read(file, `console.error(\`not ended: \${${value}} (\${errorKind(err)})\`);`))).toEqual([{ file, value }]);
            }
        },
    );

    it.each([
        ["under another name",   "import { SettingError as Said } from '@/lib/setting-error'; throw new Said(raw);"],
        ["as a value",           "const Said = SettingError; throw new Said(raw);"],
        ["as a base class",      "class Said extends SettingError {}"],
        ["given to a function",  "wrap(logError);"],
    ])("a class or a logger that is used %s is found", (_what, code) => {
        expect(read("lib/made-up.ts", code).handedOn).not.toEqual([]);
    });

    it("a value of another file's list is found in the text of a setting", () => {
        const { settings } = read("lib/made-up.ts", "throw new SettingError(`[env] ${name} is wrong`);");

        expect(settings.filter(({ file, value }) => !IN_SETTINGS[file]?.includes(value))).toHaveLength(1);
    });
});

/**
 * A message of the monitoring leaves the app. What it is made of: the same rule as for
 * the log, and the addresses and the token stay in the one file that asks the services.
 */
describe("the source: what is told outside", () => {
    /** Values in the words of `lib/monitoring/notices.ts`. What the database has of an incident holds no text of an error (docs/MONITORING.md). */
    const IN_MESSAGE = [
        // An incident.
        "id", "operation", "kind", "isOne && description !== null ? `${kind} - ${description}` : kind", "description", "isOne ? place && fileAndLine(place) : null", "errors",
        "version && shortVersion(version)", "stamp(openedAt)",
        // A service: its name and its problem, in fixed words or as "of a service" below says.
        "name", "service.name", "problem", "stamp(since)", "stamp(service.since)", "duration(lasted)", "shortVersion(version)",
        // Parts of a time, counts.
        "day", "month", "year", "time", "minutes", "Math.floor(minutes / 60)", "minutes % 60", "others", "count", "services.length + incidents.length",
        // One of the above with its name; a line that is too long, cut.
        "value", "line.slice(0, LONGEST_LINE - 1)",
        // Lines of the log, which are checked above.
        "what",
    ];

    it("only values that are on the list", () => {
        const file = "lib/monitoring/notices.ts";
        const source = ts.createSourceFile(file, readSource(file), ts.ScriptTarget.Latest, true);
        const values = new Set<string>();
        const visit = (node: ts.Node): void => {
            if (ts.isTemplateExpression(node)) for (const value of valuesOf(node, source)) values.add(value);
            // [name, value] of `fields`.
            if (ts.isArrayLiteralExpression(node) && node.elements.length === 2 && ts.isStringLiteral(node.elements[0])) for (const value of valuesOf(node.elements[1], source)) values.add(value);
            ts.forEachChild(node, visit);
        };
        visit(source);

        expect([...values].filter((value) => !IN_MESSAGE.includes(value))).toEqual([]);
        expect(IN_MESSAGE.filter((value) => !values.has(value))).toEqual([]);
    });

    it("of a service: fixed words, the kind of an error, or what the log says of a mail that failed", () => {
        const problems = serverFiles.flatMap((file) => firstArguments(file, ["reportMailProblem"])).map((argument) => (ts.isStringLiteral(argument) ? "fixed words" : argument.getText()));
        expect(problems.sort()).toEqual(["failure.text", "fixed words"]);

        const notices = codeOf("lib/monitoring/notices.ts");
        expect([...notices.matchAll(/\.fails\((.*)\);/g)].map(([, problem]) => problem)).toEqual(["problem", "problem", "reasonOf(err)"]);
        expect(codeOf("lib/monitoring/collector.ts")).toMatch(/mailFailed\(problem: string\): void \{\s*this\.notices\.mailFailed\(problem\);/);
    });

    it("the settings are read where the monitoring starts, and what fails in a channel is said in fixed words, a status or a kind", () => {
        expect(serverFiles.filter((file) => /\breadNoticeSettings\b/.test(codeOf(file))).sort()).toEqual(["lib/env.ts", "lib/monitoring/start.ts"]);
        expect(serverFiles.filter((file) => /\bopenChannels\b/.test(codeOf(file))).sort()).toEqual(["lib/monitoring/channels.ts", "lib/monitoring/start.ts"]);
        const channels = codeOf("lib/monitoring/channels.ts");
        expect([...channels.matchAll(/^\s*(?:if .*)?\breturn (.*);$/gm)].map(([, value]) => value)).toEqual([
            "`HTTP ${answer.status}`", 'confirms(text) ? null : "an answer that does not confirm it"', "reasonOf(err)",
        ]);
    });
});

describe("the log when something fails", () => {
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    let lines: string[];
    let streams: Array<MockInstance<typeof process.stdout.write>>;

    beforeEach(() => {
        lines = [];
        for (const method of methods) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
        streams = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write")];
        vi.stubEnv("TMDB_API_TOKEN", "FAKE_TOKEN");
        vi.stubEnv("NODE_ENV", "production");
        vi.spyOn(Math, "random").mockReturnValue(0);
        vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    });

    afterEach(() => {
        const written = streams.flatMap((stream) => stream.mock.calls.map(([chunk]) => String(chunk))).join("");
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        expect(`${lines.join("\n")}${written}`).not.toMatch(/FAKE/i);
    });

    /** The search of a person, with TMDb answering this. */
    async function searchWhile(answer: () => Promise<Response>) {
        vi.useFakeTimers();
        vi.stubGlobal("fetch", vi.fn(answer));
        const result = searchWithFallback({ query: "FAKE secret film" });
        await vi.advanceTimersByTimeAsync(20_000);
        return result;
    }

    it("TMDb answers with a page instead of JSON: the text of the parse error quotes the page, the line does not", async () => {
        const page = "<html>FAKE_SECRET</html>";
        expect(() => { JSON.parse(page); }).toThrow("FAKE");

        const result = await searchWhile(async () => new Response(page));

        expect(result).toEqual({ source: "db", results: [], incomplete: true });
        expect(lines).toEqual(["[searchWithFallback] TMDB fallback failed: SyntaxError - a text is not JSON"]);
    });

    it("TMDb refuses: the lines name the path and the status, not what was searched for", async () => {
        await searchWhile(async () => new Response("FAKE_BODY", { status: 503 }));

        expect(lines).toEqual([
            "[tmdbFetch] 503 on /search/multi - retry 1/3 after 1000ms",
            "[tmdbFetch] 503 on /search/multi - retry 2/3 after 2000ms",
            "[tmdbFetch] 503 on /search/multi - retry 3/3 after 4000ms",
            "[searchWithFallback] TMDB fallback failed: TmdbHttpError 503 - TMDb has a failure of its own",
        ]);
    });

    it("the network fails: the code of the cause, not the address in its text", async () => {
        await searchWhile(async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED FAKE_ADDRESS:443"), { code: "ECONNREFUSED" }) }); });

        expect(lines.at(-1)).toBe("[searchWithFallback] TMDB fallback failed: TypeError < Error ECONNREFUSED - a request to another server failed: the connection was refused");
    });

    it("the token of TMDb is missing: the line names the variable", async () => {
        vi.stubEnv("TMDB_API_TOKEN", "");

        await searchWhile(async () => new Response("{}"));

        expect(lines).toEqual(["[searchWithFallback] TMDB fallback failed: SettingError: [tmdb] TMDB_API_TOKEN is not set"]);
    });

    it("a wrong number of parallel requests to TMDb: the error names the variable and does not repeat its value", async () => {
        vi.stubEnv("TMDB_MAX_CONCURRENCY", "FAKE_SECRET");
        vi.resetModules();

        await expect(import("@/lib/tmdb")).rejects.toThrow(/^\[tmdb\] Invalid TMDB_MAX_CONCURRENCY\. Must be a positive integer\.$/);
    });

    // A number with something behind it is read as the number, as before.
    it.each<[string, (id: string) => Promise<Response>, string]>([
        ["a title",     (tmdbId) => getMedia(jsonRequest("GET", "/api/media/movie/x"), { params: Promise.resolve({ mediaType: "movie", tmdbId }) }), "Failed to load media movie/12"],
        ["a title, for its recommendations", (tmdbId) => getRecommendations(jsonRequest("GET", "/api/media/movie/x/recommendations"), { params: Promise.resolve({ mediaType: "movie", tmdbId }) }), "Failed to load recommendations for movie/12"],
        ["a franchise", (id) => getCollection(jsonRequest("GET", "/api/collections/x"), { params: Promise.resolve({ id }) }), "Failed to fetch collection 12"],
        ["a person",    (id) => getPerson(jsonRequest("GET", "/api/people/x"), { params: Promise.resolve({ id }) }), "Failed to fetch person 12"],
    ])("the number of %s in the address: only the number reaches a line, and what is no number is refused without one", async (_what, ask, where) => {
        signedInAs("FAKE_USER");
        vi.stubGlobal("fetch", vi.fn(async () => new Response('{"results":[]}')));
        const failed = Object.assign(new Error("FAKE"), { name: "PrismaClientInitializationError", errorCode: "P1001" });
        vi.mocked(prisma.mediaItem.findUnique).mockRejectedValue(failed);
        vi.mocked(prisma.movieCollection.findUnique).mockRejectedValue(failed);
        vi.mocked(prisma.person.findUnique).mockRejectedValue(failed);

        expect((await ask("12FAKE_SECRET")).status).toBe(502);
        for (const id of ["FAKE_SECRET", "-1", "0", ""]) expect((await ask(id)).status).toBe(400);

        expect(lines).toEqual([`${where}: PrismaClientInitializationError P1001 - the database server cannot be reached`]);
    });

    it.each([
        ["the title",           getMedia],
        ["its recommendations", getRecommendations],
    ])("the type in the address of %s: one that is not on the list is refused, without a line", async (_what, get) => {
        signedInAs("FAKE_USER");

        const res = await get(jsonRequest("GET", "/api/media/x/12"), { params: Promise.resolve({ mediaType: "FAKE_SECRET", tmdbId: "12" }) });

        expect(res.status).toBe(400);
        expect(lines).toEqual([]);
    });

    // The types of the answer promise a number, and nothing holds TMDb to them.
    it.each<[string, (people: object[]) => object]>([
        ["movie", (people) => ({ id: 12, title: "x", credits: { crew: [], cast: people } })],
        ["tv",    (people) => ({ id: 12, name: "x", created_by: [], aggregate_credits: { cast: people.map((person) => ({ ...person, roles: [person] })) } })],
    ])("a person in an answer of TMDb (%s): the lines have checked numbers only, and who has none is left out", async (mediaType, details) => {
        const failed = Object.assign(new Error("FAKE"), { name: "PrismaClientKnownRequestError", code: "P2024" });
        vi.mocked(prisma.person.upsert).mockRejectedValueOnce(failed).mockResolvedValueOnce({ id: "FAKE_PERSON" } as never);
        vi.mocked(prisma.personCredit.upsert).mockRejectedValueOnce(failed);
        const people = ["FAKE_SECRET", { FAKE: 1 }, null, 7, 8].map((id, i) => ({ id, name: "FAKE_NAME", credit_id: `FAKE_CREDIT_${i}` }));

        await syncPeopleCreditsForMediaItem({ tmdbId: 12, mediaType, title: "FAKE_TITLE" } as never, details(people) as never);

        expect(lines).toEqual([
            `[syncPeople] person 7 of ${mediaType}/12 not stored: PrismaClientKnownRequestError P2024 - no connection of the pool became free in time`,
            `[syncPeople] credit of person 8 in ${mediaType}/12 not stored: PrismaClientKnownRequestError P2024 - no connection of the pool became free in time`,
        ]);
    });

    it("a query of a route fails: the class, the codes and the call, not the values of the query; the answer stays what it was", async () => {
        signedInAs("FAKE_USER");
        vi.mocked(prisma.userMedia.findMany).mockRejectedValue(Object.assign(
            new Error('Invalid `prisma.userMedia.findMany()` invocation: { where: { userId: "FAKE_USER" } } at `FAKE_HOST:5432`'),
            { name: "PrismaClientKnownRequestError", code: "P2010", meta: { code: "57014", message: "FAKE_META" }, clientVersion: "FAKE" },
        ));

        const res = await getLibrary(jsonRequest("GET", "/api/movies?q=FAKE"));

        expect([res.status, await res.json()]).toEqual([500, []]);
        expect(lines).toEqual(["Failed to fetch library: PrismaClientKnownRequestError P2010 57014 - PostgreSQL cancelled the statement, usually at its time limit; query userMedia.findMany"]);
    });
});
