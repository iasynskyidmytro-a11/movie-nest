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
vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
vi.mock("@/lib/tmdb", () => ({ searchPerson: vi.fn(), getPersonDetails: vi.fn(), getPersonCombinedCredits: vi.fn() }));

import { searchPerson, getPersonDetails } from "@/lib/tmdb";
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

describe("the people search on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;

    const removePeople = () =>
        db.raw.person.deleteMany({ where: { tmdbPersonId: { gte: FIRST_ID, lte: RESTORED_ID } } });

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
        expect(searchPerson).toHaveBeenCalledWith(query);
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
