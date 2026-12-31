import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";

// Which code runs, as the log says it when the server starts.

/** `lib/env.ts` checks other variables when it is loaded. */
async function load() {
    vi.stubEnv("DATABASE_URL", "postgresql://user:not-a-real-password@127.0.0.1:1/none");
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-32-chars-long-enough!");
    const [{ appVersion }, { appCommit }] = await Promise.all([import("@/lib/app-version"), import("@/lib/env")]);
    return { appVersion, appCommit };
}

let root: string;
const built = (id: string, folder = ".next") => {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    fs.writeFileSync(path.join(root, folder, "BUILD_ID"), id);
};

beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "app-version-")); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
    vi.spyOn(process, "cwd").mockReturnValue(root);
    vi.stubEnv("APP_COMMIT", undefined);
    vi.stubEnv("NEXT_DIST_DIR", undefined);
    built("Yk3_a-Zq9");
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe("appVersion", () => {
    it("the commit that the setting names", async () => {
        const { appVersion } = await load();
        vi.stubEnv("APP_COMMIT", " 0123ABC ");

        expect(appVersion()).toBe("commit 0123abc");
    });

    it.each(["FAKE_SECRET", "012345", "0".repeat(41), "0123abc; FAKE"])("%j is no commit: the number of the build, and the value is not repeated", async (value) => {
        const { appVersion, appCommit } = await load();
        vi.stubEnv("APP_COMMIT", value);

        expect(appCommit()).toBeNull();
        expect(appVersion()).toBe("build Yk3_a-Zq9");
    });

    it.each([undefined, "", "  "])("%j is not set: the number of the build, from the folder that was built into", async (value) => {
        const { appVersion, appCommit } = await load();
        vi.stubEnv("APP_COMMIT", value);
        vi.stubEnv("NEXT_DIST_DIR", ".next/e2e");
        built("other", ".next/e2e");

        expect(appCommit()).toBeUndefined();
        expect(appVersion()).toBe("build other");
    });

    it("no build, or a file that holds something else: unknown", async () => {
        const { appVersion } = await load();

        built("FAKE SECRET");
        expect(appVersion()).toBe("unknown");

        fs.rmSync(path.join(root, ".next", "BUILD_ID"));
        expect(appVersion()).toBe("unknown");
    });
});
