/**
 * @vitest-environment jsdom
 */
import { useState, type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Who takes Esc when a dialog and a message are open together. Nothing of Radix is
// replaced: which layer gets the key is decided there.

import { MediaList } from "@/components/media-list";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToastAction } from "@/components/ui/toast";
import { Toaster } from "@/components/ui/toaster";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/hooks/use-toast";
import type { MovieFromSearch } from "@/types/movie";

const MESSAGE_MS = 8000;

interface WindowProps {
    name?:            string;
    onOpenChange?:    (open: boolean) => void;
    onEscapeKeyDown?: (event: KeyboardEvent) => void;
    children?:        ReactNode;
}

function PlainWindow({ name = "Window", onOpenChange, onEscapeKeyDown, children }: WindowProps) {
    return (
        <Dialog onOpenChange={onOpenChange}>
            <DialogTrigger>Open {name}</DialogTrigger>
            <DialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <DialogTitle>{name}</DialogTitle>
                <DialogDescription>Text of {name}</DialogDescription>
                {children}
            </DialogContent>
        </Dialog>
    );
}

function QuestionWindow({ name = "Window", onOpenChange, onEscapeKeyDown, children }: WindowProps) {
    return (
        <AlertDialog onOpenChange={onOpenChange}>
            <AlertDialogTrigger>Open {name}</AlertDialogTrigger>
            <AlertDialogContent onEscapeKeyDown={onEscapeKeyDown}>
                <AlertDialogTitle>{name}</AlertDialogTitle>
                <AlertDialogDescription>Text of {name}</AlertDialogDescription>
                {children}
            </AlertDialogContent>
        </AlertDialog>
    );
}

// A layer inside a window, open from the moment it is asked for.
const INNER_LAYERS: Record<string, ReactNode> = {
    select: (
        <Select defaultOpen>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="a">Inner layer</SelectItem></SelectContent>
        </Select>
    ),
    popover: (
        <Popover defaultOpen>
            <PopoverTrigger>Trigger</PopoverTrigger>
            <PopoverContent>Inner layer</PopoverContent>
        </Popover>
    ),
    menu: (
        <DropdownMenu defaultOpen>
            <DropdownMenuTrigger>Trigger</DropdownMenuTrigger>
            <DropdownMenuContent><DropdownMenuItem>Inner layer</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
    ),
    tooltip: (
        <TooltipProvider>
            <Tooltip defaultOpen>
                <TooltipTrigger>Trigger</TooltipTrigger>
                <TooltipContent>Inner layer</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    ),
};

function Inner({ layer }: { layer: ReactNode }) {
    const [shown, setShown] = useState(false);
    return <><button onClick={() => setShown(true)}>Show the inner layer</button>{shown && layer}</>;
}

const show = (...windows: ReactNode[]) => render(<><Toaster />{...windows}</>);
const press = (name: string) => fireEvent.click(screen.getByText(name));
const say = () => act(() => {
    toast({ title: "Added to Nest!", duration: MESSAGE_MS, action: <ToastAction altText="Undo">Undo</ToastAction> });
});
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

const isOpen = (name = "Window") => screen.queryByText(name, { selector: "h2" }) !== null;
const undo = () => screen.queryByRole("button", { name: "Undo" });
const hasInner = () => screen.queryAllByText("Inner layer").length > 0;

/** True when somebody took the key: then the page under the dialog leaves it alone. */
const escape = (from: Element = document.activeElement ?? document.body, init: KeyboardEventInit = {}) =>
    !fireEvent.keyDown(from, { key: "Escape", ...init });

// jsdom runs no animation. With this each layer has one, and it leaves when `ended` says so.
function animateLayers() {
    vi.stubGlobal("CSS", { escape: (text: string) => text });
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
        const style = real(element, pseudo);
        const state = element.getAttribute("data-state");
        return state ? new Proxy(style, {
            get: (target, key): unknown => {
                if (key === "animationName") return element.getAttribute("data-state") === "closed" ? "leave" : "enter";
                const value: unknown = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
            },
        }) : style;
    });
}
const ended = () => act(() => {
    document.querySelectorAll('[data-state="closed"]').forEach((element) => {
        element.dispatchEvent(Object.assign(new Event("animationend"), { animationName: "leave" }));
    });
});

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
    // The list of messages outlives the page of a test.
    wait(60_000);
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe.each([["a window", PlainWindow], ["a question", QuestionWindow]])("Esc with %s and a message", (_, Window) => {
    it("closes the dialog; a message that came after it stays with its Undo until its time is over", () => {
        show(<Window key="w" />);
        press("Open Window");
        say();
        wait(1000);

        expect(escape()).toBe(true);
        expect([isOpen(), undo() !== null]).toEqual([false, true]);
        wait(MESSAGE_MS - 1100);
        expect(undo()).not.toBeNull();
        wait(200);
        expect(undo()).toBeNull();
    });

    it("closes the dialog; a message that was there before it stays", () => {
        show(<Window key="w" />);
        say();
        press("Open Window");

        expect(escape()).toBe(true);
        expect([isOpen(), undo() !== null]).toEqual([false, true]);
    });

    it.each(["before", "after"])("a second Esc closes neither the message that came %s the dialog nor the dialog again, and reaches the page", (when) => {
        const onOpenChange = vi.fn();
        show(<Window key="w" onOpenChange={onOpenChange} />);
        if (when === "before") say();
        press("Open Window");
        if (when === "after") say();
        onOpenChange.mockClear();

        escape();
        expect(escape()).toBe(false);
        expect(undo()).not.toBeNull();
        expect(onOpenChange.mock.calls).toEqual([[false]]);
    });

    it("leaves both when the dialog refuses, and the page is told that the key is taken", () => {
        let refuses = true;
        show(<Window key="w" onEscapeKeyDown={(event) => { if (refuses) event.preventDefault(); }} />);
        press("Open Window");
        say();

        expect(escape()).toBe(true);
        expect([isOpen(), undo() !== null]).toEqual([true, true]);
        refuses = false;
        expect(escape()).toBe(true);
        expect([isOpen(), undo() !== null]).toEqual([false, true]);
    });

    it("leaves both while a text is being composed", () => {
        show(<Window key="w" />);
        press("Open Window");
        say();

        escape(undefined, { isComposing: true });
        expect([isOpen(), undo() !== null]).toEqual([true, true]);
    });

    it("does not click what the dialog stands in", () => {
        const onClick = vi.fn();
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a card that opens a title
        show(<div key="card" onClick={onClick}><Window /></div>);
        press("Open Window");
        say();
        onClick.mockClear();

        escape();
        expect(isOpen()).toBe(false);
        expect(onClick).not.toHaveBeenCalled();
    });

    it("closes the dialog also when the key comes from inside the message", () => {
        show(<Window key="w" />);
        press("Open Window");
        say();

        expect(escape(undo()!)).toBe(true);
        expect([isOpen(), undo() !== null]).toEqual([false, true]);
    });
});

describe("Esc with two dialogs and a message", () => {
    it.each([
        ["beside each other", [<PlainWindow key="1" name="Lower" />, <QuestionWindow key="2" name="Upper" />]],
        ["one inside the other", [<PlainWindow key="1" name="Lower"><QuestionWindow name="Upper" /></PlainWindow>]],
    ])("closes the upper one, and the lower one only by the next press: %s", (_, windows) => {
        show(...windows);
        press("Open Lower");
        press("Open Upper");
        say();

        escape();
        expect([isOpen("Lower"), isOpen("Upper"), undo() !== null]).toEqual([true, false, true]);
        escape();
        expect([isOpen("Lower"), isOpen("Upper"), undo() !== null]).toEqual([false, false, true]);
    });

    it("a second Esc while the upper one is still leaving does not reach the lower one", () => {
        animateLayers();
        show(<PlainWindow key="1" name="Lower"><QuestionWindow name="Upper" /></PlainWindow>);
        press("Open Lower");
        press("Open Upper");
        say();

        escape();
        expect(screen.getByRole("alertdialog", { hidden: true }).getAttribute("data-state")).toBe("closed");
        expect(escape()).toBe(true);
        ended();
        expect([isOpen("Lower"), isOpen("Upper"), undo() !== null]).toEqual([true, false, true]);
    });
});

describe("Esc with a message that is leaving", () => {
    it("closes the dialog by the first press", () => {
        animateLayers();
        show(<PlainWindow key="w" />);
        press("Open Window");
        say();
        wait(MESSAGE_MS);
        expect(undo()!.closest("li")!.getAttribute("data-state")).toBe("closed");

        escape();
        ended();
        expect(isOpen()).toBe(false);
    });
});

describe.each(Object.entries(INNER_LAYERS))("Esc with a %s inside a dialog and a message", (_, layer) => {
    it("closes the inner layer first, then the dialog, and never the message", () => {
        show(<PlainWindow key="w"><Inner layer={layer} /></PlainWindow>);
        press("Open Window");
        say();
        press("Show the inner layer");
        wait(100);
        expect(hasInner()).toBe(true);

        escape();
        expect([hasInner(), isOpen(), undo() !== null]).toEqual([false, true, true]);
        escape();
        expect([isOpen(), undo() !== null]).toEqual([false, true]);
    });

    it("does not close the dialog under the inner layer when the message came last", () => {
        show(<PlainWindow key="w"><Inner layer={layer} /></PlainWindow>);
        press("Open Window");
        press("Show the inner layer");
        wait(100);
        say();

        escape();
        expect(isOpen()).toBe(true);
        escape();
        expect([hasInner(), isOpen()]).toEqual([false, true]);
        escape();
        expect(isOpen()).toBe(false);
    });
});

describe("Esc during a move of many titles", () => {
    const TITLE = { id: "tmdb-movie-1", mediaType: "movie", title: "The First Harbour", genre: "Drama", year: "2000" } as unknown as MovieFromSearch;
    const listProps: ComponentProps<typeof MediaList> = {
        mode: "nest", media: [TITLE], filterCount: 1, totalCount: 1, selectedId: null, onSelect: () => {},
        page: 1, totalPages: 1, onPageChange: () => {}, pageSize: 10, isPageSizeMeasured: true, onPageSizeChange: () => {},
        searchTerm: "", onSearchChange: () => {}, sortAsc: false, onSortChange: () => {},
        editMode: "move", selectedIds: new Set([TITLE.id]), onToggleId: () => {}, onSelectMany: () => {}, onUnselectMany: () => {},
        addCount: 0, removeCount: 0, moveCount: 1, onEditModeChange: () => {}, onSave: () => {}, onBulkMove: () => Promise.resolve(true),
    };

    it.each(["before", "after"])("closes neither the question nor the message that came %s it, and works again when the move has failed", async (when) => {
        let fail = () => {};
        const onBulkMove = () => new Promise<boolean>((resolve) => { fail = () => resolve(false); });
        show(<MediaList key="list" {...listProps} onBulkMove={onBulkMove} />);
        if (when === "before") say();
        fireEvent.click(screen.getByRole("button", { name: /^Move 1 to/ }));
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        if (when === "after") say();

        expect(escape()).toBe(true);
        expect(escape()).toBe(true);
        expect([screen.queryByRole("alertdialog") !== null, undo() !== null]).toEqual([true, true]);

        await act(async () => { fail(); });
        expect(escape()).toBe(true);
        expect([screen.queryByRole("alertdialog") !== null, undo() !== null]).toEqual([false, true]);
    });
});

describe("Esc with a dialog alone or a message alone", () => {
    it.each([["a window", PlainWindow], ["a question", QuestionWindow]])("closes %s once and takes the key", (_, Window) => {
        const onOpenChange = vi.fn();
        show(<Window key="w" onOpenChange={onOpenChange} />);
        press("Open Window");
        onOpenChange.mockClear();

        expect(escape()).toBe(true);
        expect(isOpen()).toBe(false);
        expect(onOpenChange.mock.calls).toEqual([[false]]);
    });

    it("closes a message and leaves the key to the page", () => {
        show();
        say();
        expect(escape()).toBe(false);
        expect(undo()).toBeNull();
    });

    it("closes a message when the dialog was closed with its button", () => {
        show(<PlainWindow key="w" />);
        press("Open Window");
        say();
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect([isOpen(), undo() !== null]).toEqual([false, true]);

        escape();
        expect(undo()).toBeNull();
    });

    it("closes a message that has the focus, also after Esc has closed the dialog", () => {
        show(<PlainWindow key="w" />);
        press("Open Window");
        say();
        escape();
        act(() => undo()!.focus());

        escape();
        expect(undo()).toBeNull();
    });
});
