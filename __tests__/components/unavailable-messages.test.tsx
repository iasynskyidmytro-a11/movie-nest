/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

// Two more forms that can meet a limit which could not be checked: the page
// behind the emailed sign-in link, and "Delete Account" in Settings. Both
// show a neutral "temporarily unavailable" - not a wrong link, not "too many
// attempts" - and both can simply be tried again.
// (The form with the code: email-code-sign-in.test.tsx.)

vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("token=link-token") }));

import { EmailLinkSignIn } from "@/components/email-link-sign-in";
import { DeleteAccountForm } from "@/components/delete-account-form";
import { signIn } from "next-auth/react";

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

beforeEach(() => {
    vi.mocked(signIn).mockReset();
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("the page of the emailed link", () => {
    it("the link cannot be checked: 'temporarily unavailable', and the link is not declared dead", async () => {
        vi.mocked(signIn).mockResolvedValue({ error: "SignInUnavailable", status: 401, ok: false, url: null });
        render(<EmailLinkSignIn />);

        fireEvent.click(button("Sign in"));

        expect(await screen.findByText("Sign-in by email is temporarily unavailable. Please try again later.")).toBeTruthy();
        // Not "Link not valid": the same link can be tried again.
        expect(screen.getByText("Finish signing in")).toBeTruthy();
        expect(screen.queryByText("Get a new code")).toBeNull();
        expect(button("Sign in").disabled).toBe(false);
    });

    it("a link that really is used up still says so", async () => {
        vi.mocked(signIn).mockResolvedValue({ error: "EmailLinkInvalid", status: 401, ok: false, url: null });
        render(<EmailLinkSignIn />);

        fireEvent.click(button("Sign in"));

        expect(await screen.findByText("Link not valid")).toBeTruthy();
        expect(screen.getByText("Get a new code")).toBeTruthy();
    });
});

describe("Delete Account in Settings", () => {
    const answer = (status: number, body: unknown) =>
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

    async function pressSend() {
        render(<DeleteAccountForm />);
        fireEvent.click(button("Delete Account"));
        fireEvent.click(button("Send confirmation email"));
    }

    it("503 (the limit on these emails could not be checked): 'temporarily unavailable', nothing is shown as sent", async () => {
        answer(503, { error: "Temporarily unavailable. Please try again later." });

        await pressSend();

        expect(await screen.findByText("Temporarily unavailable. Please try again later.")).toBeTruthy();
        expect(screen.queryByText(/Confirmation email sent/)).toBeNull();
        expect(button("Send confirmation email").disabled).toBe(false);
    });

    it("429 keeps its own sentence", async () => {
        answer(429, { error: "Too many requests. Please try again later." });

        await pressSend();

        expect(await screen.findByText("Too many attempts. Please try again in an hour.")).toBeTruthy();
    });

    it("a failed send keeps its own sentence too", async () => {
        answer(502, { error: "Email failed" });

        await pressSend();

        expect(await screen.findByText("We couldn't send the email. Please try again in a few minutes.")).toBeTruthy();
    });
});
