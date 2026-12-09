/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { HomeNotifications } from "@/components/home-notifications";

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock("next/navigation", () => ({
    useSearchParams: vi.fn(),
    useRouter:       vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({
    toast: vi.fn(),
}));

import { useSearchParams, useRouter } from "next/navigation";
import { toast } from "@/hooks/use-toast";

// ── Helpers ───────────────────────────────────────────────────────────────────

function setupNav(params: Record<string, string> = {}) {
    const sp = new URLSearchParams(params);
    vi.mocked(useSearchParams).mockReturnValue({
        get:      (key: string) => sp.get(key),
        toString: () => sp.toString(),
    } as any);
    vi.mocked(useRouter).mockReturnValue({ replace: vi.fn() } as any);
}

function getReplace() {
    return vi.mocked(useRouter).mock.results.at(-1)?.value?.replace as ReturnType<typeof vi.fn>;
}

function renderComponent() {
    let result: ReturnType<typeof render>;
    act(() => { result = render(<HomeNotifications />); });
    return result!;
}

beforeEach(() => {
    vi.clearAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("HomeNotifications", () => {

    // Toast shown ─────────────────────────────────────────────────────────────

    it("deleted=true: shows account-deleted toast once", () => {
        setupNav({ deleted: "true" });
        renderComponent();

        expect(vi.mocked(toast)).toHaveBeenCalledOnce();
        expect(vi.mocked(toast)).toHaveBeenCalledWith(
            expect.objectContaining({ title: "Account deleted" })
        );
    });

    // URL cleanup ─────────────────────────────────────────────────────────────

    it("deleted=true only: replaces URL with bare /", () => {
        setupNav({ deleted: "true" });
        renderComponent();

        expect(getReplace()).toHaveBeenCalledOnce();
        expect(getReplace()).toHaveBeenCalledWith("/");
    });

    it("deleted=true with extra params: preserves other params, removes only deleted", () => {
        const sp = new URLSearchParams({ deleted: "true", foo: "bar", page: "2" });
        vi.mocked(useSearchParams).mockReturnValue({
            get:      (key: string) => sp.get(key),
            toString: () => sp.toString(),
        } as any);
        const mockReplace = vi.fn();
        vi.mocked(useRouter).mockReturnValue({ replace: mockReplace } as any);

        renderComponent();

        expect(mockReplace).toHaveBeenCalledOnce();
        const calledWith: string = mockReplace.mock.calls[0][0];
        expect(calledWith).toMatch(/^\//);
        expect(calledWith).toContain("foo=bar");
        expect(calledWith).toContain("page=2");
        expect(calledWith).not.toContain("deleted");
    });

    // No-op when param absent ─────────────────────────────────────────────────

    it("no query params: toast is never called", () => {
        setupNav({});
        renderComponent();

        expect(vi.mocked(toast)).not.toHaveBeenCalled();
    });

    it("no query params: router.replace is never called", () => {
        setupNav({});
        renderComponent();

        expect(getReplace()).not.toHaveBeenCalled();
    });

    it("unrelated params only: does nothing", () => {
        setupNav({ foo: "bar", tab: "security" });
        renderComponent();

        expect(vi.mocked(toast)).not.toHaveBeenCalled();
        expect(getReplace()).not.toHaveBeenCalled();
    });

    it("deleted=false: does nothing", () => {
        setupNav({ deleted: "false" });
        renderComponent();

        expect(vi.mocked(toast)).not.toHaveBeenCalled();
        expect(getReplace()).not.toHaveBeenCalled();
    });

    // Re-render protection ────────────────────────────────────────────────────

    it("re-render: toast fires only once despite multiple renders", () => {
        setupNav({ deleted: "true" });

        let rerender!: ReturnType<typeof render>["rerender"];
        act(() => {
            const result = render(<HomeNotifications />);
            rerender = result.rerender;
        });

        act(() => { rerender(<HomeNotifications />); });
        act(() => { rerender(<HomeNotifications />); });

        expect(vi.mocked(toast)).toHaveBeenCalledOnce();
    });
});
