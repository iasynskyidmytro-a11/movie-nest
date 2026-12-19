/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("callbackUrl=/people") }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

import { GoogleAuthButton } from "@/components/ui/google-auth-button";
import { toast } from "@/hooks/use-toast";
import { signIn } from "next-auth/react";

const press = () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("Continue with Google", () => {
    it("says so when the sign-in could not start, and the next press tries again", async () => {
        // What NextAuth's signIn() does when the server gives no answer.
        vi.mocked(signIn).mockRejectedValueOnce(new TypeError("Failed to fetch"));
        render(<GoogleAuthButton />);

        press();
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive", title: "Sign-in failed" }));

        press();
        await waitFor(() => expect(signIn).toHaveBeenCalledTimes(2));
        expect(signIn).toHaveBeenLastCalledWith("google", { callbackUrl: "/people" });
        expect(toast).toHaveBeenCalledTimes(1);
    });
});
