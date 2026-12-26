import { describe, it, expect, vi } from "vitest";
import { getServerSession } from "next-auth";
import { signedInAs, notSignedIn } from "../helpers/route-call";

// NextAuth's session lookup is replaced; the redirect is Next's own, which
// leaves the page by throwing. That a session ended in the registry comes
// back as "nobody" is shown on a real database:
// `__tests__/postgres/session-revocation-postgres.test.ts`.
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: { marker: "the app's own options" } }));

import { getSessionUserId, requireUserId } from "@/lib/auth/require-user";
import { authOptions } from "@/lib/auth";

const lookupAnswers = (session: unknown) => vi.mocked(getServerSession).mockResolvedValue(session as never);
const SENT_AWAY = { digest: expect.stringMatching(/^NEXT_REDIRECT;[a-z]+;\/session-expired;/) as string };

describe("who is signed in", () => {
    it("a valid session: its user id, for a route and for a page", async () => {
        signedInAs("user_1");

        expect(await getSessionUserId()).toBe("user_1");
        expect(await requireUserId()).toBe("user_1");
    });

    it.each([
        ["no session", null],
        ["an empty session", {}],
        ["a session without a user id", { user: { email: "ghost@example.com" } }],
        ["a session with an empty user id", { user: { id: "" } }],
    ])("%s: null for a route, a page sends the visitor to /session-expired", async (_name, session) => {
        lookupAnswers(session);

        expect(await getSessionUserId()).toBeNull();
        await expect(requireUserId()).rejects.toMatchObject(SENT_AWAY);
    });

    it("the lookup is given the app's own options - without them the session registry is not asked", async () => {
        signedInAs("user_1");

        await getSessionUserId();

        expect(getServerSession).toHaveBeenCalledWith(authOptions);
    });

    it("the answer is not remembered: a session that ended between two calls is refused by the second", async () => {
        signedInAs("user_1");
        expect(await requireUserId()).toBe("user_1");

        notSignedIn();

        expect(await getSessionUserId()).toBeNull();
        await expect(requireUserId()).rejects.toMatchObject(SENT_AWAY);
    });

    it("a lookup that throws is not taken for 'nobody': the error goes on as it is", async () => {
        const fault = new Error("There is a problem with the server configuration.");
        vi.mocked(getServerSession).mockRejectedValue(fault);

        await expect(getSessionUserId()).rejects.toBe(fault);
        await expect(requireUserId()).rejects.toBe(fault);
    });
});
