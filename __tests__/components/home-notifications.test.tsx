/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { HomeNotifications } from "@/components/home-notifications";

// ── Module mocks ──────────────────────────────────────────────────────────────

// The address the page was opened with, and the router's `replace`.
const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
    useSearchParams: () => nav.params,
    useRouter:       () => ({ replace: nav.replace }),
}));

vi.mock("@/hooks/use-toast", () => ({
    toast: vi.fn(),
}));

import { toast } from "@/hooks/use-toast";

const openedWith = (params: Record<string, string>) => { nav.params = new URLSearchParams(params); };

beforeEach(() => {
    vi.clearAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("HomeNotifications", () => {

    // Toast shown ─────────────────────────────────────────────────────────────

    it("deleted=true: shows account-deleted toast once", () => {
        openedWith({ deleted: "true" });
        render(<HomeNotifications />);

        expect(vi.mocked(toast)).toHaveBeenCalledOnce();
        expect(vi.mocked(toast)).toHaveBeenCalledWith(
            expect.objectContaining({ title: "Account deleted" })
        );
    });

    // URL cleanup ─────────────────────────────────────────────────────────────

    it("deleted=true only: replaces URL with bare /", () => {
        openedWith({ deleted: "true" });
        render(<HomeNotifications />);

        expect(nav.replace).toHaveBeenCalledOnce();
        expect(nav.replace).toHaveBeenCalledWith("/");
    });

    it("deleted=true with extra params: preserves other params, removes only deleted", () => {
        openedWith({ deleted: "true", foo: "bar", page: "2" });
        render(<HomeNotifications />);

        expect(nav.replace).toHaveBeenCalledOnce();
        const calledWith: string = nav.replace.mock.calls[0][0];
        expect(calledWith).toMatch(/^\//);
        expect(calledWith).toContain("foo=bar");
        expect(calledWith).toContain("page=2");
        expect(calledWith).not.toContain("deleted");
    });

    // No-op when param absent ─────────────────────────────────────────────────

    it("no query params: does nothing", () => {
        openedWith({});
        render(<HomeNotifications />);

        expect(vi.mocked(toast)).not.toHaveBeenCalled();
        expect(nav.replace).not.toHaveBeenCalled();
    });

    it("unrelated params only: does nothing", () => {
        openedWith({ foo: "bar", tab: "security" });
        render(<HomeNotifications />);

        expect(vi.mocked(toast)).not.toHaveBeenCalled();
        expect(nav.replace).not.toHaveBeenCalled();
    });

    it("deleted=false: does nothing", () => {
        openedWith({ deleted: "false" });
        render(<HomeNotifications />);

        expect(vi.mocked(toast)).not.toHaveBeenCalled();
        expect(nav.replace).not.toHaveBeenCalled();
    });

    // Re-render protection ────────────────────────────────────────────────────

    it("re-render: toast fires only once despite multiple renders", () => {
        openedWith({ deleted: "true" });

        const { rerender } = render(<HomeNotifications />);
        rerender(<HomeNotifications />);
        rerender(<HomeNotifications />);

        expect(vi.mocked(toast)).toHaveBeenCalledOnce();
    });
});
