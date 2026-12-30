import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";
import { jsonRequest, signedInAs } from "../helpers/route-call";

/**
 * The people search, `POST /api/people/search`, against a REAL PostgreSQL: the
 * rules by which a name matches are the SQL function `person_search_key()` and
 * the column that PostgreSQL computes with it, so a pretend database shows
 * nothing of them.
 * The session and TMDb are replaced.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file leaves in
 * it: nothing - its people are removed in `afterAll`.
 */

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: async () => null }));
vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
vi.mock("@/lib/tmdb", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/lib/tmdb")>(),
    searchPerson: vi.fn(), getPersonDetails: vi.fn(), getPersonCombinedCredits: vi.fn(),
}));

import { searchPerson, getPersonCombinedCredits, getPersonDetails } from "@/lib/tmdb";
import { GET as openPerson } from "@/app/api/people/[id]/route";
import { POST as importPerson } from "@/app/api/people/import/route";
import { POST as searchPeople } from "@/app/api/people/search/route";

vi.setConfig({ testTimeout: 30_000 });

const FIRST_ID = 87_400_000;
const CROWD = 25;

const PEOPLE: Array<{ name: string; popularity?: number | null; deleted?: boolean }> = [
    { name: "Léa Seydoux" },
    { name: "Daniel Day-Lewis" },
    { name: "Peter O'Toole" },
    { name: "Lupita Nyong’o" },
    { name: "Søren Malling" },
    { name: "Łukasz Żal" },
    { name: "Андрей Тарковский" },
    { name: "Mary  Ann\u00A0Spaced" },
    { name: "Zoe\u0308 Decomposed" },
    { name: "Fifty%Fifty_Name" },
    { name: "Orderly Unknown", popularity: null },
    { name: "Orderly Minor",   popularity: 0.5 },
    { name: "Orderly Star",    popularity: 90 },
    { name: "Orderly Beta",    popularity: 7 },
    { name: "Orderly Alpha",   popularity: 7 },
    { name: "Vanished Person", deleted: true },
    ...Array.from({ length: CROWD }, (_, i) => ({ name: `Crowded ${i}`, popularity: i })),
];

const IMPORTED_ID = FIRST_ID + PEOPLE.length;
const RESTORED_ID = IMPORTED_ID + 1;

// People whom TMDb flags as adult, by what is known about their works. A title of
// the catalogue decides by its own mark, whatever the mark of the work says.
const FLAGGED_FROM = RESTORED_ID + 1;
const ORDINARY_TITLE = 87_410, ADULT_TITLE = 87_411, NO_TITLE = 87_412;
type Work = { mediaId: number; mediaType: "movie" | "tv"; adult: boolean };
const film = (mediaId: number, adult: boolean): Work => ({ mediaId, mediaType: "movie", adult });
const FLAGGED: Array<{ name: string; visible: boolean; works: Work[] }> = [
    { name: "Flagged without works",                    visible: false, works: [] },
    { name: "Flagged adult work without a title",       visible: false, works: [film(NO_TITLE, true)] },
    { name: "Flagged ordinary work without a title",    visible: true,  works: [film(NO_TITLE, true), film(NO_TITLE + 1, false)] },
    { name: "Flagged work marked by its title alone",   visible: false, works: [film(ADULT_TITLE, false)] },
    { name: "Flagged work ordinary by its title",       visible: true,  works: [film(ORDINARY_TITLE, true)] },
    { name: "Flagged series with the number of a film", visible: true,  works: [film(ADULT_TITLE, true), { mediaId: ADULT_TITLE, mediaType: "tv", adult: false }] },
];
const LAST_ID = FLAGGED_FROM + FLAGGED.length - 1;

describe("the people search on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;

    const removePeople = async () => {
        await db.raw.person.deleteMany({ where: { tmdbPersonId: { gte: FIRST_ID, lte: LAST_ID } } });     // credits go with their person
        await db.raw.mediaItem.deleteMany({ where: { tmdbId: { in: [ORDINARY_TITLE, ADULT_TITLE] } } });
    };

    async function search(query: string) {
        const response = await searchPeople(jsonRequest("POST", "/api/people/search", { query }));
        expect(response.status).toBe(200);
        return await response.json() as { source: string; results: Array<{ name: string }> };
    }
    const names = async (query: string) => (await search(query)).results.map(({ name }) => name);

    beforeAll(async () => {
        db = await openTestDatabase("people-search");
        await removePeople();
        await db.raw.person.createMany({
            data: PEOPLE.map(({ name, popularity = 1, deleted }, i) => ({
                tmdbPersonId: FIRST_ID + i, name, popularity, tmdbDeletedAt: deleted ? new Date() : null,
            })),
        });
        await db.raw.mediaItem.createMany({
            data: [
                { tmdbId: ORDINARY_TITLE, mediaType: "movie", title: "An ordinary film" },
                { tmdbId: ADULT_TITLE,    mediaType: "movie", title: "An adult film", adult: true },
            ],
        });
        const now = new Date();
        for (const [i, { name, works }] of FLAGGED.entries()) {
            await db.raw.person.create({
                data: {
                    tmdbPersonId: FLAGGED_FROM + i, name, adult: true, popularity: 1, detailsSyncedAt: now, creditsSyncedAt: now,
                    personCredits: { create: works.map((work, n) => ({ ...work, tmdbCreditId: `flagged-${i}-${n}`, title: "A work", character: "Frank", department: "Acting" })) },
                },
            });
        }
    }, 180_000);

    beforeEach(() => {
        signedInAs("user_test_abc");
        vi.mocked(searchPerson).mockReset().mockResolvedValue({ results: [] });
    });

    afterAll(async () => {
        if (db) {
            await removePeople().catch(() => {});
            await db.close();
        }
    });

    it.each([
        ["a part inside the name",              "eydou",          "Léa Seydoux"],
        ["another case",                        "LÉA SEY",        "Léa Seydoux"],
        ["no accent in the query",              "lea",            "Léa Seydoux"],
        ["an accent only in the query",         "Dániel",         "Daniel Day-Lewis"],
        ["an accent as a character of its own", "zoë",            "Zoe\u0308 Decomposed"],
        ["a space for a hyphen",                "day lewis",      "Daniel Day-Lewis"],
        ["a long dash for a hyphen",            "day—lewis",      "Daniel Day-Lewis"],
        ["a curly apostrophe for a plain one",  "o’toole",        "Peter O'Toole"],
        ["a plain apostrophe for a curly one",  "nyong'o",        "Lupita Nyong’o"],
        ["spaces around and doubled",           "  peter   o'",   "Peter O'Toole"],
        ["odd spaces in the name",              "mary ann space", "Mary  Ann\u00A0Spaced"],
        ["o for ø",                             "soren",          "Søren Malling"],
        ["ø for ø",                             "Søren",          "Søren Malling"],
        ["l for ł",                             "lukasz zal",     "Łukasz Żal"],
        ["another alphabet",                    "АНДРЕИ ТАРК",    "Андрей Тарковский"],
    ])("finds a person by %s", async (_rule, query, name) => {
        expect(await names(query)).toEqual([name]);
        expect(searchPerson).not.toHaveBeenCalled();
    });

    it.each([
        ["a typing error",               "seydux"],
        ["an apostrophe left out",       "otoole"],
        ["a hyphen left out",            "daylewis"],
        ["% as a sign for any text",     "dan%lewis"],
        ["_ as a sign for any letter",   "dani_l"],
        ["nothing but a hyphen",         "-"],
        ["a character no text can hold", "lea\0"],
    ])("finds nobody by %s, and asks TMDb", async (_rule, query) => {
        expect(await search(query)).toEqual({ source: "tmdb", results: [] });
        expect(searchPerson).toHaveBeenCalledWith(query, { includeAdult: true });
    });

    it("% and _ are found as they are", async () => {
        expect(await names("y%f")).toEqual(["Fifty%Fifty_Name"]);
        expect(await names("y_n")).toEqual(["Fifty%Fifty_Name"]);
    });

    it("the best known come first, then by name, and people without a popularity last", async () => {
        expect(await names("orderly")).toEqual([
            "Orderly Star", "Orderly Alpha", "Orderly Beta", "Orderly Minor", "Orderly Unknown",
        ]);
    });

    it("no more than 20 people are returned, and they are the best known", async () => {
        const best = Array.from({ length: 20 }, (_, i) => `Crowded ${CROWD - 1 - i}`);
        expect(await names("crowded")).toEqual(best);
    });

    it("a person of the catalogue has the fields of the contract", async () => {
        const { source, results } = await search("lea seydoux");
        expect(source).toBe("db");
        expect(results).toEqual([
            { id: expect.any(String), tmdbPersonId: FIRST_ID, name: "Léa Seydoux", profilePath: null, knownForDept: null },
        ]);
    });

    it("a person is found by the present name: after the import, and after TMDb has changed the name", async () => {
        vi.mocked(getPersonDetails, { partial: true }).mockResolvedValue({ id: IMPORTED_ID, name: "Jørgen Før-Navn" });
        vi.mocked(getPersonCombinedCredits).mockResolvedValue({ id: IMPORTED_ID, cast: [], crew: [] });
        const importIt = () => importPerson(jsonRequest("POST", "/api/people/import", { tmdbPersonId: IMPORTED_ID }));

        const first = await importIt();
        expect(first.status).toBe(201);
        expect(await names("jorgen for navn")).toEqual(["Jørgen Før-Navn"]);

        await db.raw.person.update({ where: { tmdbPersonId: IMPORTED_ID }, data: { name: "Jørgen Nytt’navn" } });
        expect(await names("jorgen nytt'navn")).toEqual(["Jørgen Nytt’navn"]);
        expect(await names("jorgen for navn")).toEqual([]);

        // The key of the search is internal: neither answer of the import names it.
        const again = await importIt();
        expect(again.status).toBe(200);
        for (const answer of [first, again]) expect((await answer.json()).person).not.toHaveProperty("searchName");
    });

    it("the key of a name is computed with an empty search_path too, as pg_restore does it", async () => {
        await db.inTransaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL search_path = ''`);
            await tx.person.create({ data: { tmdbPersonId: RESTORED_ID, name: "Restored Ångstrøm-Żuk" } });
        });

        expect(await names("restored angstrom zuk")).toEqual(["Restored Ångstrøm-Żuk"]);
    });

    it("of the people flagged as adult the search finds those with an ordinary work, and the page and the import open the same ones", async () => {
        const visible = FLAGGED.filter((person) => person.visible).map(({ name }) => name).sort();

        expect((await names("flagged")).sort()).toEqual(visible);

        const opened: string[] = [], imported: string[] = [];
        for (const [i, { name }] of FLAGGED.entries()) {
            const id = FLAGGED_FROM + i;
            const page = await openPerson(jsonRequest("GET", `/api/people/${id}`), { params: Promise.resolve({ id: String(id) }) });
            if (page.status === 200) opened.push(name);
            else expect(page.status, name).toBe(404);
            const stored = await importPerson(jsonRequest("POST", "/api/people/import", { tmdbPersonId: id }));
            if (stored.status === 200) imported.push(name);
            else expect(stored.status, name).toBe(404);
        }
        expect(opened.sort()).toEqual(visible);
        expect(imported.sort()).toEqual(visible);
    });

    it("the search at TMDb: a flagged person is left out while the catalogue hides them, and shown for an ordinary work that is stored", async () => {
        vi.mocked(searchPerson).mockResolvedValue({
            results: FLAGGED.map(({ name }, i) => ({
                id: FLAGGED_FROM + i, name, adult: true, known_for: [{ id: NO_TITLE, media_type: "movie", title: "A made-up film", adult: true }],
            })),
        });

        expect((await names("nobody in the catalogue")).sort()).toEqual(FLAGGED.filter((person) => person.visible).map(({ name }) => name).sort());
    });

    it("a soft-deleted person is not found, and TMDb is asked", async () => {
        vi.mocked(searchPerson).mockResolvedValue({
            results: [{ id: 5, name: "Vanished Person", profile_path: "/p.jpg", known_for_department: "Acting" }],
        });

        expect(await search("vanished")).toEqual({
            source:  "tmdb",
            results: [{ tmdbPersonId: 5, name: "Vanished Person", profilePath: "/p.jpg", knownForDept: "Acting" }],
        });
    });
});
