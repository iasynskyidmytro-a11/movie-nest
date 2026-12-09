/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, act } from "@testing-library/react";

// The two ways this component can make the browser leave the page are
// replaced by recorders; what they do themselves is covered in
// `__tests__/unit/log-out.test.ts`.
vi.mock("@/lib/log-out", () => ({
    logOutEverywhere:           vi.fn(),
    leaveThroughSessionExpired: vi.fn(),
}));

import { ActiveSessions } from "@/components/active-sessions";
import { leaveThroughSessionExpired, logOutEverywhere } from "@/lib/log-out";

const MIN  = 60 * 1000;
const HOUR = 60 * MIN;

// A Thursday, 15:00 local time. Only the clock is frozen - timers run, so
// the testing library can wait for things as usual.
const NOW = new Date(2026, 10, 26, 15, 0, 0);
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const CURRENT = { id: "sess_current", os: "Windows", browser: "Chrome", createdAt: ago(6 * 24 * HOUR), lastActiveAt: ago(3 * MIN), isCurrent: true };
const PHONE   = { id: "sess_phone",   os: "Android", browser: "Chrome", createdAt: ago(3 * 24 * HOUR), lastActiveAt: ago(2 * HOUR), isCurrent: false };
const MAC     = { id: "sess_mac",     os: "macOS",   browser: "Safari", createdAt: ago(9 * 24 * HOUR), lastActiveAt: new Date(2026, 10, 25, 9, 0).toISOString(), isCurrent: false };

type Reply = { status: number; body?: unknown } | "network-error";
const reply = (r: Reply) => {
    if (r === "network-error") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: { "content-type": "application/json" } });
};
const listOf = (...sessions: unknown[]): Reply => ({ status: 200, body: { count: sessions.length, sessions } });

// The pretend server: what a GET of the list answers next, what a DELETE
// answers, and everything that was asked of it.
const server = {
    lists:   [] as Reply[],
    deletes: [] as Reply[],
    calls:   [] as Array<{ method: string; url: string; init?: RequestInit }>,
};
const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    server.calls.push({ method, url: String(url), init });
    if (method === "GET") {
        // The last scripted answer repeats, so an extra read is visible as a
        // call without the test falling over.
        return reply(server.lists.length > 1 ? server.lists.shift()! : server.lists[0]);
    }
    return reply(server.deletes.shift() ?? { status: 500 });
});
const gets    = () => server.calls.filter((c) => c.method === "GET");
const deletes = () => server.calls.filter((c) => c.method === "DELETE");

const rowOf = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
const signOutButtonOf = (name: string) => within(rowOf(name)).getByRole("button", { name: `Sign out of ${name}` });
const dialog = () => screen.getByRole("alertdialog");
const allDevicesButton = () => screen.getByRole("button", { name: "Sign out from all devices" });
const ready = () => screen.findByText("Active sessions").then(() => waitFor(() => expect(screen.queryByText("Loading sessions...")).toBeNull()));

async function confirmSignOutOf(name: string) {
    fireEvent.click(signOutButtonOf(name));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Sign out" }));
}
async function confirmSignOutEverywhere() {
    fireEvent.click(allDevicesButton());
    fireEvent.click(within(dialog()).getByRole("button", { name: "Sign out everywhere" }));
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    server.lists = [listOf(CURRENT, PHONE, MAC)];
    server.deletes = [];
    server.calls = [];
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(logOutEverywhere).mockResolvedValue({ ok: true });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// ── what is shown ────────────────────────────────────────────────────────────

describe("Active sessions - the list", () => {
    it("says it is loading until the server has answered", async () => {
        let answer!: (r: Response) => void;
        fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));

        render(<ActiveSessions />);

        expect(screen.getByText("Loading sessions...")).toBeTruthy();
        expect((allDevicesButton() as HTMLButtonElement).disabled).toBe(true);
        await act(async () => { answer(reply(listOf(CURRENT)) as Response); });
        await ready();
        expect(screen.getByText("Windows · Chrome")).toBeTruthy();
    });

    it("one session, the current one: named, marked, counted - and with no Sign out button of its own", async () => {
        server.lists = [listOf(CURRENT)];

        render(<ActiveSessions />);
        await ready();

        expect(screen.getByText("1 session")).toBeTruthy();
        expect(screen.getByText("Windows · Chrome")).toBeTruthy();
        expect(screen.getByText("Current session · Active now")).toBeTruthy();
        expect(screen.getByText("Current")).toBeTruthy();
        expect(within(rowOf("Windows · Chrome")).queryByRole("button")).toBeNull();
    });

    it("several sessions: the count from the server, each with its system, browser and last activity", async () => {
        render(<ActiveSessions />);
        await ready();

        expect(screen.getByText("3 sessions")).toBeTruthy();
        expect(within(rowOf("Android · Chrome")).getByText("Last active 2 hours ago")).toBeTruthy();
        expect(within(rowOf("macOS · Safari")).getByText("Last active yesterday")).toBeTruthy();
        expect(within(rowOf("Windows · Chrome")).getByText("Current session · Active now")).toBeTruthy();
    });

    it("exactly one session is marked current, and every other one has a Sign out button", async () => {
        render(<ActiveSessions />);
        await ready();

        expect(screen.getAllByText("Current")).toHaveLength(1);
        expect(signOutButtonOf("Android · Chrome")).toBeTruthy();
        expect(signOutButtonOf("macOS · Safari")).toBeTruthy();
        expect(within(rowOf("Windows · Chrome")).queryByRole("button")).toBeNull();
    });

    it("the count is the server's, not something worked out here", async () => {
        server.lists = [{ status: 200, body: { count: 7, sessions: [CURRENT, PHONE] } }];

        render(<ActiveSessions />);
        await ready();

        expect(screen.getByText("7 sessions")).toBeTruthy();
    });

    it("shows nothing beyond that: no id, no address, no raw browser string", async () => {
        const { container } = render(<ActiveSessions />);
        await ready();

        const text = container.textContent ?? "";
        expect(text).not.toMatch(/sess_|Mozilla|AppleWebKit|\d+\.\d+\.\d+\.\d+/);
        expect(text).not.toMatch(/[–—]/);          // app text uses a plain hyphen
    });

    it("the list is asked for once, uncached, and not polled", async () => {
        render(<ActiveSessions />);
        await ready();
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });

        expect(gets()).toHaveLength(1);
        expect(gets()[0].url).toBe("/api/account/sessions");
        expect(gets()[0].init).toEqual({ cache: "no-store" });
    });

    it("an empty list is said plainly, with a way to check again", async () => {
        server.lists = [listOf(), listOf(CURRENT)];

        render(<ActiveSessions />);
        await ready();
        expect(screen.getByText("No active sessions to show.")).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: "Check again" }));
        expect(await screen.findByText("Windows · Chrome")).toBeTruthy();
    });
});

describe("Active sessions - the list cannot be loaded", () => {
    it.each([
        ["the server says 503",       { status: 503, body: { error: "Service temporarily unavailable" } } as Reply],
        ["the network is down",       "network-error" as Reply],
        ["the answer is not a list",  { status: 200, body: { nonsense: true } } as Reply],
    ])("%s: says so, signs nobody out, and offers to check again", async (_name, failure) => {
        server.lists = [failure, listOf(CURRENT, PHONE)];

        render(<ActiveSessions />);

        expect(await screen.findByText("We couldn't load your sessions right now.")).toBeTruthy();
        expect(leaveThroughSessionExpired).not.toHaveBeenCalled();
        expect(logOutEverywhere).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Check again" }));
        expect(await screen.findByText("2 sessions")).toBeTruthy();
    });

    it("401 - this browser's session is over: the page is handed to /session-expired, nothing is cleared here", async () => {
        server.lists = [{ status: 401, body: { error: "Unauthorized" } }];

        render(<ActiveSessions />);

        await waitFor(() => expect(leaveThroughSessionExpired).toHaveBeenCalledTimes(1));
        expect(logOutEverywhere).not.toHaveBeenCalled();
    });
});

// ── ending one other session ─────────────────────────────────────────────────

describe("Active sessions - signing out another session", () => {
    it("asks first, naming the session", async () => {
        render(<ActiveSessions />);
        await ready();

        fireEvent.click(signOutButtonOf("Android · Chrome"));

        expect(within(dialog()).getByText("Sign out of this session?")).toBeTruthy();
        expect(dialog().textContent).toContain("Android · Chrome will be signed out");
        expect(dialog().textContent).toContain("Your other sessions stay signed in");
        expect(deletes()).toHaveLength(0);
    });

    it("Cancel: nothing is sent, nothing changes", async () => {
        render(<ActiveSessions />);
        await ready();

        fireEvent.click(signOutButtonOf("Android · Chrome"));
        fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));

        await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
        expect(deletes()).toHaveLength(0);
        expect(gets()).toHaveLength(1);
        expect(screen.getByText("3 sessions")).toBeTruthy();
    });

    it("after Cancel the keyboard focus is back on the button that opened the confirmation", async () => {
        render(<ActiveSessions />);
        await ready();
        const button = signOutButtonOf("Android · Chrome");

        fireEvent.click(button);
        fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));

        await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(button));
    });

    it("confirmed: that session's id goes to the server - and nothing else - then the list and the count are read again", async () => {
        server.lists = [listOf(CURRENT, PHONE, MAC), listOf(CURRENT, MAC)];
        server.deletes = [{ status: 200, body: { ok: true } }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        expect(await screen.findByText("Signed out of Android · Chrome.")).toBeTruthy();
        expect(deletes()).toHaveLength(1);
        expect(deletes()[0].url).toBe("/api/account/sessions/sess_phone");
        expect(deletes()[0].init).toEqual({ method: "DELETE" });          // no body: no user id travels
        expect(gets()).toHaveLength(2);
        expect(screen.getByText("2 sessions")).toBeTruthy();
        expect(screen.queryByText("Android · Chrome")).toBeNull();
        expect(screen.getByText("macOS · Safari")).toBeTruthy();
    });

    it("the result message takes the keyboard focus - the button that was pressed is gone with its row", async () => {
        server.lists = [listOf(CURRENT, PHONE), listOf(CURRENT)];
        server.deletes = [{ status: 200, body: { ok: true } }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        const message = await screen.findByText("Signed out of Android · Chrome.");
        await waitFor(() => expect(document.activeElement).toBe(message));
        expect(message.getAttribute("role")).toBe("status");
    });

    it("404 - it was gone already: said neutrally, and the list is read again", async () => {
        server.lists = [listOf(CURRENT, PHONE, MAC), listOf(CURRENT, MAC)];
        server.deletes = [{ status: 404, body: { error: "Not found" } }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        expect(await screen.findByText("Android · Chrome had already been signed out.")).toBeTruthy();
        expect(gets()).toHaveLength(2);
        expect(screen.getByText("2 sessions")).toBeTruthy();
    });

    it("409 - it is this browser's own session: pointed to Log out, list read again", async () => {
        server.deletes = [{ status: 409, body: { error: "This is your current session. Use Log out to end it." } }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        expect(await screen.findByText(/session you are using right now. Use Log out in the menu/)).toBeTruthy();
        expect(gets()).toHaveLength(2);
        expect(leaveThroughSessionExpired).not.toHaveBeenCalled();
    });

    it("403 - refused: said so, without any claim about the session", async () => {
        server.deletes = [{ status: 403, body: { error: "Forbidden" } }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        const message = await screen.findByText("The request was refused. Reload the page and try again.");
        expect(message.getAttribute("role")).toBe("alert");
    });

    it("401 - this browser's own session is over: handed to /session-expired, no message, no second request", async () => {
        server.deletes = [{ status: 401, body: { error: "Unauthorized" } }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        await waitFor(() => expect(leaveThroughSessionExpired).toHaveBeenCalledTimes(1));
        expect(gets()).toHaveLength(1);
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([
        ["503",                  { status: 503, body: { error: "Service temporarily unavailable" } } as Reply],
        ["no answer at all",     "network-error" as Reply],
        ["an unexpected answer", { status: 500 } as Reply],
    ])("%s - the outcome is unknown: says it could not be CONFIRMED, never that the session survived, and reads the list again", async (_name, failure) => {
        server.deletes = [failure];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        const message = await screen.findByRole("alert");
        expect(message.textContent).toContain("We couldn't confirm whether Android · Chrome was signed out.");
        expect(message.textContent).toContain("The list shows what the server reports right now");
        expect(message.textContent).not.toMatch(/still active|still signed in|was not signed out|is still/i);
        expect(gets()).toHaveLength(2);
    });

    it("...and when the list then shows the session gone, that is simply what is shown", async () => {
        // The DELETE was carried out late: 503 to us, but the row is gone.
        server.lists = [listOf(CURRENT, PHONE, MAC), listOf(CURRENT, MAC)];
        server.deletes = [{ status: 503 }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        await screen.findByRole("alert");
        expect(screen.queryByText("Android · Chrome")).toBeNull();
        expect(screen.getByText("2 sessions")).toBeTruthy();
    });

    it("...and when the list cannot be read either: says both, offers to check again, and checking again works", async () => {
        server.lists = [listOf(CURRENT, PHONE, MAC), { status: 503 }, listOf(CURRENT, MAC)];
        server.deletes = [{ status: 503 }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        expect(await screen.findByText(/We couldn't confirm whether Android · Chrome was signed out\. The list can't be loaded at the moment either/)).toBeTruthy();
        expect(leaveThroughSessionExpired).not.toHaveBeenCalled();
        expect(document.body.textContent).not.toMatch(/still signed in|still active|was not signed out/i);

        fireEvent.click(screen.getByRole("button", { name: "Check again" }));

        expect(await screen.findByText("2 sessions")).toBeTruthy();
        expect(screen.queryByText("Android · Chrome")).toBeNull();
    });

    it("...and when the re-read says this browser's session is over (401): handed to /session-expired", async () => {
        server.lists = [listOf(CURRENT, PHONE), { status: 401 }];
        server.deletes = [{ status: 503 }];

        render(<ActiveSessions />);
        await ready();
        await confirmSignOutOf("Android · Chrome");

        await waitFor(() => expect(leaveThroughSessionExpired).toHaveBeenCalledTimes(1));
    });
});

// ── pressing twice ───────────────────────────────────────────────────────────

describe("Active sessions - one thing at a time", () => {
    it("while a sign-out is on its way every action is disabled, and a second press sends nothing", async () => {
        let answer!: (r: Response) => void;
        render(<ActiveSessions />);
        await ready();
        fetchMock.mockImplementationOnce(async (url, init) => {
            server.calls.push({ method: init?.method ?? "GET", url: String(url), init });
            return new Promise<Response>((resolve) => { answer = resolve; });
        });

        fireEvent.click(signOutButtonOf("Android · Chrome"));
        const confirm = within(dialog()).getByRole("button", { name: "Sign out" });
        fireEvent.click(confirm);
        fireEvent.click(confirm);                       // a double click on the confirmation

        await waitFor(() => expect((signOutButtonOf("macOS · Safari") as HTMLButtonElement).disabled).toBe(true));
        expect((allDevicesButton() as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(signOutButtonOf("macOS · Safari"));       // disabled: does nothing
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(deletes()).toHaveLength(1);

        await act(async () => { answer(reply({ status: 200, body: { ok: true } }) as Response); });
        await screen.findByText("Signed out of Android · Chrome.");
        expect((signOutButtonOf("macOS · Safari") as HTMLButtonElement).disabled).toBe(false);
    });

    it("a double click on 'Sign out everywhere' starts it once", async () => {
        vi.mocked(logOutEverywhere).mockReturnValue(new Promise(() => {}));      // the browser is leaving
        render(<ActiveSessions />);
        await ready();

        fireEvent.click(allDevicesButton());
        const confirm = within(dialog()).getByRole("button", { name: "Sign out everywhere" });
        fireEvent.click(confirm);
        fireEvent.click(confirm);

        await waitFor(() => expect((allDevicesButton() as HTMLButtonElement).disabled).toBe(true));
        expect(logOutEverywhere).toHaveBeenCalledTimes(1);
    });
});

// ── all devices ──────────────────────────────────────────────────────────────

describe("Active sessions - sign out from all devices", () => {
    it("asks first, and says plainly that this session ends too and a new sign-in is needed", async () => {
        render(<ActiveSessions />);
        await ready();

        fireEvent.click(allDevicesButton());

        expect(within(dialog()).getByText("Sign out from all devices?")).toBeTruthy();
        expect(dialog().textContent).toContain("including the one you are using now");
        expect(dialog().textContent).toContain("You will have to sign in again");
        expect(logOutEverywhere).not.toHaveBeenCalled();
    });

    it("Cancel: nothing happens", async () => {
        render(<ActiveSessions />);
        await ready();

        fireEvent.click(allDevicesButton());
        fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));

        await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
        expect(logOutEverywhere).not.toHaveBeenCalled();
        expect(deletes()).toHaveLength(0);
    });

    it("confirmed: goes through the shared log-out module - this component neither calls the API for it nor touches the cookie", async () => {
        render(<ActiveSessions />);
        await ready();
        await confirmSignOutEverywhere();

        await waitFor(() => expect(logOutEverywhere).toHaveBeenCalledTimes(1));
        expect(deletes()).toHaveLength(0);
        // The browser is on its way to /login: nothing is announced, nothing can be pressed.
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByRole("status")).toBeNull();
        expect((allDevicesButton() as HTMLButtonElement).disabled).toBe(true);
        expect(gets()).toHaveLength(1);
    });

    it("this browser's session was already over: the module is taking the browser out; no claim that all devices were signed out", async () => {
        vi.mocked(logOutEverywhere).mockResolvedValue({ ok: false, reason: "session-ended" });
        const { container } = render(<ActiveSessions />);
        await ready();
        await confirmSignOutEverywhere();

        await waitFor(() => expect(logOutEverywhere).toHaveBeenCalledTimes(1));
        expect(container.textContent).not.toMatch(/all sessions were signed out|Signed out/);
        expect(gets()).toHaveLength(1);
    });

    it("the outcome is unknown: no success message, no automatic log out - the list is read again and the message says 'couldn't confirm'", async () => {
        vi.mocked(logOutEverywhere).mockResolvedValue({ ok: false, reason: "unconfirmed" });
        render(<ActiveSessions />);
        await ready();
        await confirmSignOutEverywhere();

        const message = await screen.findByRole("alert");
        expect(message.textContent).toBe("We couldn't confirm that all sessions were signed out. The list shows what the server reports right now - you can try again.");
        expect(message.textContent).not.toMatch(/still active|still signed in on|were not signed out/i);
        expect(gets()).toHaveLength(2);
        expect(logOutEverywhere).toHaveBeenCalledTimes(1);
        expect(leaveThroughSessionExpired).not.toHaveBeenCalled();
        // It can be tried again.
        expect((allDevicesButton() as HTMLButtonElement).disabled).toBe(false);
    });

    it("...the re-read says this browser's session is over (the request did go through): the page is handed to /session-expired", async () => {
        vi.mocked(logOutEverywhere).mockResolvedValue({ ok: false, reason: "unconfirmed" });
        server.lists = [listOf(CURRENT, PHONE), { status: 401 }];
        render(<ActiveSessions />);
        await ready();
        await confirmSignOutEverywhere();

        await waitFor(() => expect(leaveThroughSessionExpired).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("...the server still does not answer: a neutral message, 'Check again', and trying again later goes through", async () => {
        vi.mocked(logOutEverywhere).mockResolvedValueOnce({ ok: false, reason: "unconfirmed" }).mockResolvedValueOnce({ ok: true });
        server.lists = [listOf(CURRENT, PHONE), "network-error", listOf(CURRENT, PHONE)];
        const { container } = render(<ActiveSessions />);
        await ready();
        await confirmSignOutEverywhere();

        expect(await screen.findByText("We couldn't confirm that all sessions were signed out, and the list can't be loaded at the moment. Check again in a minute.")).toBeTruthy();
        // The request may have gone through - late - and ended this very
        // session. Nothing on the block may say the person is still signed in.
        expect(container.textContent).not.toMatch(/still signed in|still active|were not signed out/i);

        fireEvent.click(screen.getByRole("button", { name: "Check again" }));
        expect(await screen.findByText("2 sessions")).toBeTruthy();
        await confirmSignOutEverywhere();

        await waitFor(() => expect(logOutEverywhere).toHaveBeenCalledTimes(2));
    });
});

// ── the marks next to the system and the browser ─────────────────────────────

describe("Active sessions - marks of the system and the browser", () => {
    const session = (os: string, browser: string, id = `sess_${os}_${browser}`) =>
        ({ id, os, browser, createdAt: ago(2 * HOUR), lastActiveAt: ago(1 * HOUR), isCurrent: false });
    /** The two marks of a row, in the order they are drawn: the system's, then the browser's. */
    const marksOf = (name: string) =>
        Array.from(rowOf(name).querySelectorAll("[data-device-icon]")).map((el) => el.getAttribute("data-device-icon"));

    it.each([
        ["Windows", "Chrome"],
        ["macOS",   "Safari"],
        ["Linux",   "Firefox"],
        ["Android", "Chrome"],
        ["iOS",     "Safari"],
        ["Windows", "Edge"],
    ])("%s · %s: each word has its own mark in front of it", async (os, browser) => {
        server.lists = [listOf(session(os, browser))];

        render(<ActiveSessions />);
        await ready();

        expect(marksOf(`${os} · ${browser}`)).toEqual([os, browser]);
    });

    it("every supported system and browser has a mark of its own, and no two of them share a drawing - except macOS and iOS (one maker)", async () => {
        const systems  = ["Windows", "macOS", "Linux", "Android", "iOS"];
        const browsers = ["Chrome", "Firefox", "Safari", "Edge"];
        server.lists = [listOf(...systems.map((os) => session(os, "Unknown")), ...browsers.map((browser) => session("Unknown", browser)))];

        const { container } = render(<ActiveSessions />);
        await ready();

        // The whole drawing, with the per-row ids taken out of it.
        const drawing = (name: string) =>
            container.querySelector(`svg[data-device-icon="${name}"]`)!.innerHTML.replace(/device-logo-[A-Za-z0-9]+-/g, "");
        for (const name of [...systems, ...browsers]) expect(drawing(name).length).toBeGreaterThan(50);
        expect(drawing("macOS")).toBe(drawing("iOS"));
        const distinct = new Set(["Windows", "macOS", "Linux", "Android", ...browsers].map(drawing));
        expect(distinct.size).toBe(8);
    });

    it("the logos keep their own colours; Apple's, which has none, takes the colour of the text", async () => {
        const systems  = ["Windows", "macOS", "Linux", "Android", "iOS"];
        const browsers = ["Chrome", "Firefox", "Safari", "Edge"];
        server.lists = [listOf(...systems.map((os) => session(os, "Unknown")), ...browsers.map((browser) => session("Unknown", browser)))];

        const { container } = render(<ActiveSessions />);
        await ready();
        const logo = (name: string) => container.querySelector(`svg[data-device-icon="${name}"]`)!;
        const coloursOf = (name: string) => new Set(logo(name).innerHTML.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []);

        // One colour by design: no colour of its own anywhere, the text's colour through `currentColor`.
        for (const apple of ["macOS", "iOS"]) {
            expect(logo(apple).getAttribute("fill")).toBe("currentColor");
            expect(coloursOf(apple).size).toBe(0);
            expect(logo(apple).getAttribute("class")).not.toMatch(/\btext-/);
        }
        // Everything else carries its colours in the drawing and takes none from the theme.
        for (const name of ["Windows", "Linux", "Android", ...browsers]) {
            expect(logo(name).getAttribute("fill")).toBeNull();
            expect(logo(name).innerHTML).not.toMatch(/currentColor/);
            expect(logo(name).getAttribute("class")).not.toMatch(/\btext-|dark:/);
            expect(coloursOf(name).size).toBeGreaterThan(0);
        }
        // Simple logos stay simple - Windows its one blue, Android its green
        // with the dark eyes; the many-coloured ones are not flattened into one.
        expect([...coloursOf("Windows")]).toEqual(["#0078d4"]);
        expect([...coloursOf("Android")].sort()).toEqual(["#202124", "#34a853"]);
        for (const name of ["Chrome", "Firefox", "Safari", "Edge", "Linux"]) expect(coloursOf(name).size).toBeGreaterThanOrEqual(4);
    });

    it("two rows with the same logo do not share an id: every gradient is found inside its own drawing", async () => {
        server.lists = [listOf(
            session("Windows", "Firefox", "a"), session("Linux", "Firefox", "b"), session("macOS", "Firefox", "c"),
            session("Windows", "Edge", "d"), session("Linux", "Edge", "e"), session("iOS", "Safari", "f"), session("macOS", "Safari", "g"),
        )];

        const { container } = render(<ActiveSessions />);
        await ready();

        const ids = Array.from(container.querySelectorAll("[id]")).map((el) => el.id);
        expect(ids.length).toBeGreaterThan(20);
        expect(new Set(ids).size).toBe(ids.length);                     // no id twice on the page
        for (const svg of Array.from(container.querySelectorAll("svg[data-device-icon]"))) {
            const own = new Set(Array.from(svg.querySelectorAll("[id]")).map((el) => el.id));
            const used = Array.from(svg.innerHTML.matchAll(/url\(#([^)]+)\)/g)).map((m) => m[1]);
            for (const id of used) expect(own.has(id)).toBe(true);     // found in the same drawing
        }
        // The three Firefox logos are the same drawing, apart from their ids.
        const firefox = Array.from(container.querySelectorAll('svg[data-device-icon="Firefox"]')).map((s) => s.innerHTML);
        expect(new Set(firefox).size).toBe(3);
        expect(new Set(firefox.map((h) => h.replace(/device-logo-[A-Za-z0-9]+-/g, ""))).size).toBe(1);
    });

    it.each([
        ["ChromeOS", "Chrome",           ["neutral-os", "Chrome"]],
        ["Android",  "Samsung Internet", ["Android", "neutral-browser"]],
        ["Windows",  "Opera",            ["Windows", "neutral-browser"]],
        ["Unknown",  "Unknown",          ["neutral-os", "neutral-browser"]],
        ["Haiku",    "NetSurf",          ["neutral-os", "neutral-browser"]],
        // Names of things every object has: looked up as plain words, never as properties.
        ["constructor", "toString",      ["neutral-os", "neutral-browser"]],
    ])("%s · %s: what has no mark gets the neutral one, the name stays as it is", async (os, browser, expected) => {
        server.lists = [listOf(session(os, browser))];

        render(<ActiveSessions />);
        await ready();

        expect(marksOf(`${os} · ${browser}`)).toEqual(expected);
        expect(screen.getByText(`${os} · ${browser}`)).toBeTruthy();
    });

    it("the marks are decoration: hidden from screen readers, not focusable, and the names are still read as text", async () => {
        const { container } = render(<ActiveSessions />);
        await ready();

        const marks = Array.from(container.querySelectorAll("[data-device-icon]"));
        expect(marks).toHaveLength(6);                                   // three rows, two marks each
        for (const mark of marks) {
            expect(mark.tagName.toLowerCase()).toBe("svg");
            expect(mark.getAttribute("aria-hidden")).toBe("true");
            expect(mark.getAttribute("focusable")).toBe("false");
            expect(mark.getAttribute("role")).toBeNull();
            expect(mark.querySelector("title")).toBeNull();
            expect(mark.textContent).toBe("");
        }
        // The line a screen reader gets is the words alone, exactly as before.
        expect(rowOf("Android · Chrome").querySelector("p")!.textContent).toBe("Android · Chrome");
        expect(screen.queryAllByRole("img")).toHaveLength(0);
    });

    it("nothing is fetched for them: every mark is drawn from the page's own code", async () => {
        const { container } = render(<ActiveSessions />);
        await ready();

        expect(container.querySelector("img, image, use, link, object, iframe, script, style, foreignObject")).toBeNull();
        // No address anywhere; the only `url(...)` is a gradient or filter of the same drawing.
        expect(container.innerHTML).not.toMatch(/https?:\/\/|href=|src=/);
        expect(container.innerHTML).not.toMatch(/url\((?!#device-logo-)/);
        expect(container.innerHTML).not.toMatch(/\son[a-z]+=|style=/);
        expect(gets()).toHaveLength(1);                                  // the list itself, nothing else
    });

    it("every mark is the app's small icon size; the neutral ones are drawn in the quiet text colour of both themes", async () => {
        server.lists = [listOf(CURRENT, PHONE, MAC, session("ChromeOS", "Opera"))];

        const { container } = render(<ActiveSessions />);
        await ready();

        const marks = Array.from(container.querySelectorAll("[data-device-icon]"));
        expect(marks).toHaveLength(8);
        for (const mark of marks) {
            const classes = mark.getAttribute("class") ?? "";
            expect(classes).toContain("h-4");
            expect(classes).toContain("w-4");
            expect(classes).toContain("shrink-0");
            if (String(mark.getAttribute("data-device-icon")).startsWith("neutral-")) {
                expect(classes).toMatch(/\btext-zinc-500\b/);
                expect(classes).toMatch(/\bdark:text-zinc-400\b/);
            }
        }
    });

    it("the marks change nothing about what a row does: Current has no button, the others keep their Sign out", async () => {
        render(<ActiveSessions />);
        await ready();

        expect(within(rowOf("Windows · Chrome")).queryByRole("button")).toBeNull();
        expect(within(rowOf("Windows · Chrome")).getByText("Current")).toBeTruthy();
        expect(signOutButtonOf("Android · Chrome")).toBeTruthy();
        expect(signOutButtonOf("macOS · Safari")).toBeTruthy();
    });
});

// ── more than seven sessions: the list scrolls ───────────────────────────────

describe("Active sessions - at most seven rows at once, the rest by scrolling the list", () => {
    // Eleven different devices; the first is this browser's own session.
    const DEVICES: Array<[string, string]> = [
        ["Windows", "Chrome"], ["Windows", "Edge"], ["Windows", "Firefox"], ["macOS", "Safari"], ["macOS", "Chrome"], ["Linux", "Firefox"],
        ["Android", "Chrome"], ["iOS", "Safari"], ["Linux", "Chrome"], ["Android", "Firefox"], ["macOS", "Firefox"],
    ];
    const sessions = (count: number) => DEVICES.slice(0, count).map(([os, browser], i) => ({
        id: `sess_${i}`, os, browser, createdAt: ago((i + 1) * HOUR), lastActiveAt: ago(i * 10 * MIN), isCurrent: i === 0,
    }));
    const nameOf = (i: number) => `${DEVICES[i][0]} · ${DEVICES[i][1]}`;
    const list = () => screen.getByRole("list") as HTMLUListElement;

    // A browser lays the rows out; here their heights are given by the test,
    // in the units a height is written in. What the component can read is
    // what a browser gives it: where each row is DRAWN - those units times
    // the scale the page is drawn at - and the list's width both ways.
    const LIST_WIDTH = 800;
    let heightOfRow: (index: number) => number;
    let drawnAt: number;                 // 1 = full size; the app itself is drawn at 0.75
    const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    beforeEach(() => {
        heightOfRow = () => 80;
        drawnAt = 1;
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
            let top = 0, height = 0, width = 0;
            if (this.tagName === "UL") width = LIST_WIDTH * drawnAt;
            if (this.tagName === "LI" && this.parentElement) {
                const index = Array.from(this.parentElement.children).indexOf(this);
                for (let i = 0; i < index; i++) top += heightOfRow(i) * drawnAt;
                height = heightOfRow(index) * drawnAt;
                width = LIST_WIDTH * drawnAt;
            }
            return { x: 0, y: top, top, left: 0, right: width, bottom: top + height, width, height, toJSON: () => ({}) } as DOMRect;
        });
        Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
            configurable: true,
            get(this: HTMLElement) { return this.tagName === "UL" ? LIST_WIDTH : 0; },
        });
    });
    afterEach(() => {
        vi.restoreAllMocks();
        if (originalWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalWidth);
    });

    it.each([1, 6, 7])("%i session(s): every row is shown, the list has no height limit and is not a tab stop", async (count) => {
        server.lists = [listOf(...sessions(count))];

        render(<ActiveSessions />);
        await ready();

        expect(within(list()).getAllByRole("listitem")).toHaveLength(count);
        expect(list().style.maxHeight).toBe("");
        expect(list().getAttribute("tabindex")).toBeNull();
    });

    it("8 sessions: the list is exactly as high as its first seven rows; the eighth is there, below", async () => {
        server.lists = [listOf(...sessions(8))];

        render(<ActiveSessions />);
        await ready();

        expect(within(list()).getAllByRole("listitem")).toHaveLength(8);      // nothing is left out
        expect(list().style.maxHeight).toBe("560px");                           // 7 x 80
        expect(list().className).toContain("overflow-y-auto");
        expect(screen.getByText("8 sessions")).toBeTruthy();
    });

    it("11 sessions: still seven rows high", async () => {
        server.lists = [listOf(...sessions(11))];

        render(<ActiveSessions />);
        await ready();

        expect(within(list()).getAllByRole("listitem")).toHaveLength(11);
        expect(list().style.maxHeight).toBe("560px");
    });

    it("the height is the rows' own: taller rows (wrapped text, a phone) make a taller list - no row is cut", async () => {
        server.lists = [listOf(...sessions(9))];
        // The second row wraps onto two lines; the current one (the first) has no button under it.
        heightOfRow = (i) => (i === 0 ? 64 : i === 1 ? 131 : 104);

        render(<ActiveSessions />);
        await ready();

        expect(list().style.maxHeight).toBe(`${64 + 131 + 5 * 104}px`);
    });

    it("the page is drawn at a reduced scale (as this app is): the height is still seven real rows, to a fraction of a pixel", async () => {
        server.lists = [listOf(...sessions(11))];
        drawnAt = 0.75;
        // Rows of 71.0857 units: seven of them are 497.6 - a whole-pixel reading would be off by more than one.
        heightOfRow = () => 71.0857;

        render(<ActiveSessions />);
        await ready();

        expect(list().style.maxHeight).toBe("497.6px");
    });

    it("the dividing line the block draws above the list belongs to the list's box: it is added, so the seventh row is not cut by it", async () => {
        server.lists = [listOf(...sessions(9))];
        const css = document.createElement("style");
        css.textContent = "ul { border-top: 1px solid; border-bottom: 0 none; }";
        document.head.appendChild(css);
        try {
            render(<ActiveSessions />);
            await ready();

            expect(list().style.maxHeight).toBe("561px");                    // 7 x 80, and the line
        } finally {
            css.remove();
        }
    });

    it("the window changes and the rows change height: the list is measured again", async () => {
        server.lists = [listOf(...sessions(9))];
        render(<ActiveSessions />);
        await ready();
        expect(list().style.maxHeight).toBe("560px");

        heightOfRow = () => 112;
        act(() => { window.dispatchEvent(new Event("resize")); });

        expect(list().style.maxHeight).toBe("784px");
    });

    it("only the list scrolls: the heading, the count, messages and \"Sign out from all devices\" are outside it", async () => {
        server.lists = [listOf(...sessions(9)), listOf(...sessions(9).filter((s) => s.id !== "sess_3"))];
        server.deletes = [{ status: 200, body: { ok: true } }];
        render(<ActiveSessions />);
        await ready();

        expect(list().contains(screen.getByText("Active sessions"))).toBe(false);
        expect(list().contains(screen.getByText("9 sessions"))).toBe(false);
        expect(list().contains(allDevicesButton())).toBe(false);
        // The scrolling part is the <ul> itself - the block around it has no height limit.
        expect((list().parentElement as HTMLElement).style.maxHeight).toBe("");
        expect((list().parentElement as HTMLElement).className).not.toContain("overflow");

        await confirmSignOutOf(nameOf(3));
        const message = await screen.findByText(`Signed out of ${nameOf(3)}.`);
        expect(list().contains(message)).toBe(false);
    });

    it("while it scrolls the list can take the keyboard focus and is named by the heading; the rows keep their buttons", async () => {
        server.lists = [listOf(...sessions(8))];

        render(<ActiveSessions />);
        await ready();

        expect(list().getAttribute("tabindex")).toBe("0");
        expect(document.getElementById(list().getAttribute("aria-labelledby")!)!.textContent).toBe("Active sessions");
        expect(screen.getAllByText("Current")).toHaveLength(1);
        expect(within(list()).getAllByRole("button")).toHaveLength(7);
        for (let i = 1; i < 8; i++) expect(signOutButtonOf(nameOf(i))).toBeTruthy();
        expect(within(rowOf(nameOf(0))).queryByRole("button")).toBeNull();
    });

    it("8 sessions, one is signed out: seven are left - the limit and the tab stop are gone, all seven are shown", async () => {
        server.lists = [listOf(...sessions(8)), listOf(...sessions(8).filter((s) => s.id !== "sess_7"))];
        server.deletes = [{ status: 200, body: { ok: true } }];
        render(<ActiveSessions />);
        await ready();
        expect(list().style.maxHeight).toBe("560px");

        // The row that was below the edge: its button works through the usual confirmation.
        fireEvent.click(signOutButtonOf(nameOf(7)));
        expect(dialog().textContent).toContain(`${nameOf(7)} will be signed out`);
        fireEvent.click(within(dialog()).getByRole("button", { name: "Sign out" }));

        expect(await screen.findByText(`Signed out of ${nameOf(7)}.`)).toBeTruthy();
        await waitFor(() => expect(within(list()).getAllByRole("listitem")).toHaveLength(7));
        expect(list().style.maxHeight).toBe("");
        expect(list().getAttribute("tabindex")).toBeNull();
        expect(screen.getByText("7 sessions")).toBeTruthy();
        expect(deletes().map((c) => c.url)).toEqual(["/api/account/sessions/sess_7"]);
    });

    it("9 sessions, one of the visible ones is signed out: eight are left - still seven rows high, the next row moves up", async () => {
        server.lists = [listOf(...sessions(9)), listOf(...sessions(9).filter((s) => s.id !== "sess_2"))];
        server.deletes = [{ status: 200, body: { ok: true } }];
        render(<ActiveSessions />);
        await ready();

        await confirmSignOutOf(nameOf(2));

        expect(await screen.findByText(`Signed out of ${nameOf(2)}.`)).toBeTruthy();
        await waitFor(() => expect(within(list()).getAllByRole("listitem")).toHaveLength(8));
        expect(list().style.maxHeight).toBe("560px");
        expect(list().getAttribute("tabindex")).toBe("0");
        expect(screen.queryByText(nameOf(2))).toBeNull();
    });

    it("the list could not be read again after a sign-out: no stale height limit is left on anything", async () => {
        server.lists = [listOf(...sessions(9)), "network-error"];
        server.deletes = [{ status: 200, body: { ok: true } }];
        const { container } = render(<ActiveSessions />);
        await ready();

        await confirmSignOutOf(nameOf(4));

        expect(await screen.findByText("We couldn't load your sessions right now.")).toBeTruthy();
        expect(container.querySelector("ul")).toBeNull();
        expect(container.innerHTML).not.toContain("max-height");
    });
});
