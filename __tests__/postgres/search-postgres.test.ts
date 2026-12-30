import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

/**
 * The search in the catalogue against a REAL PostgreSQL: the function
 * `immutable_unaccent()` and the index `media_item_title_search_idx` exist
 * only in raw SQL of the migrations, so no test with a pretend database
 * touches them.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file leaves in
 * it: nothing - its titles are removed in `afterAll`.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);

import { searchLocalMedia } from "@/lib/media-search";

vi.setConfig({ testTimeout: 30_000 });

const WITH_ACCENTS = 87301, WITHOUT_ACCENTS = 87302, ORIGINAL_TITLE = 87303, MISTYPED = 87304, LOOKS_ALIKE = 87305, HIDDEN = 87306;
const TITLES = [WITH_ACCENTS, WITHOUT_ACCENTS, ORIGINAL_TITLE, MISTYPED, LOOKS_ALIKE, HIDDEN];

describe("the search in the catalogue on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;

    const removeCatalogue = () => db.raw.mediaItem.deleteMany({ where: { tmdbId: { in: TITLES } } });

    const found = async (query: string) => (await searchLocalMedia({ query })).map(({ tmdbId }) => tmdbId);

    beforeAll(async () => {
        db = await openTestDatabase("search");
        await removeCatalogue();
        await db.raw.mediaItem.createMany({
            data: [
                { tmdbId: WITH_ACCENTS,    mediaType: "movie", title: "Léon" },
                { tmdbId: WITHOUT_ACCENTS, mediaType: "movie", title: "Amelie" },
                { tmdbId: ORIGINAL_TITLE,  mediaType: "movie", title: "The Chorus", originalTitle: "Les Mômes" },
                { tmdbId: MISTYPED,        mediaType: "movie", title: "Inception" },
                { tmdbId: LOOKS_ALIKE,     mediaType: "movie", title: "The Terminal" },
                { tmdbId: HIDDEN,          mediaType: "movie", title: "Zebra Crossing", adult: true },
                { tmdbId: HIDDEN,          mediaType: "tv",    title: "Zebra Crossing" },
            ],
        });
    }, 180_000);

    afterAll(async () => {
        if (db) {
            await removeCatalogue().catch(() => {});
            await db.close();
        }
    });

    it("the statistics of the titles can be refreshed with an empty search_path, as the automatic ANALYZE does it", async () => {
        // With an empty table ANALYZE does not evaluate the index expression and passes whatever the function says.
        expect(await db.raw.mediaItem.count()).toBeGreaterThan(0);

        await db.inTransaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL search_path = ''`);
            await tx.$executeRawUnsafe(`ANALYZE public."MediaItem"`);
        });

        const [{ n }] = await db.raw.$queryRaw<Array<{ n: number }>>`
            SELECT count(*)::int AS n FROM pg_stats WHERE tablename = 'media_item_title_search_idx'`;
        expect(n).toBe(1);
    });

    it("accents make no difference, in the query or in the title", async () => {
        expect(await found("leon")).toEqual([WITH_ACCENTS]);
        expect(await found("Amélie")).toEqual([WITHOUT_ACCENTS]);
        expect(await found("les momes")).toEqual([ORIGINAL_TITLE]);
    });

    it("a title marked as adult is not found, and the series with the same number and name is", async () => {
        expect(await searchLocalMedia({ query: "zebra crossing" })).toMatchObject([{ tmdbId: HIDDEN, mediaType: "tv" }]);
    });

    it("a typing error still finds the title, and a title that only looks alike is not found", async () => {
        expect(await found("inceptin")).toEqual([MISTYPED]);
        expect(await found("terminator")).toEqual([]);
    });
});
