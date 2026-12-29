/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

// The sign-in form and a refused "send": what it shows, how the two send
// buttons are held back and released, and that all of it is only a
// convenience - the server is asked again whenever the form lets a request
// out, and is the one that refuses.

vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));

import { EmailCodeSignIn } from "@/components/email-code-sign-in";
import { signIn } from "next-auth/react";
import { responseOf, type Reply } from "../helpers/fetch-replies";

const SEC = 1000;
const MIN = 60 * SEC;
const START = new Date(2026, 10, 27, 15, 0, 0).getTime();

const replies: Reply[] = [];
const asked: string[] = [];

const tooMany = (seconds?: number, code = "too_many_emails"): Reply => ({
    status: 429,
    headers: seconds === undefined ? {} : { "Retry-After": String(seconds) },
    body: {
        error: seconds === undefined
            ? "Too many sign-in emails were requested. Please try again later."
            : "The server's own sentence - the form writes the countdown itself.",
        code,
        ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }),
    },
});
const sent: Reply = { status: 200, body: { ok: true } };

const emailInput = () => screen.getByPlaceholderText("Email") as HTMLInputElement;
const codeInput = () => screen.getByPlaceholderText("6-digit code") as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const typeAddress = (address: string) => fireEvent.change(emailInput(), { target: { value: address } });
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

/** Press "Send code" and wait until the answer has been dealt with. */
async function pressSend(name = "Send code") {
    const before = asked.length;
    fireEvent.click(button(name));
    await waitFor(() => expect(asked.length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByText("Sending...")).toBeNull());
}

beforeEach(() => {
    // The clock and the form's once-a-second look at it are the test's;
    // everything else (the testing library's own waiting) runs for real.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(START);
    replies.length = 0;
    asked.length = 0;
    vi.mocked(signIn).mockReset();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        asked.push((JSON.parse(String(init?.body)) as { email: string }).email);
        const reply = replies.shift();
        if (!reply) throw new Error(`unexpected request to ${url}`);
        return responseOf(reply);
    }));
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("sign-in form - a refused request for the email, with a waiting time", () => {

    it("shows the time in minutes, rounded up, and holds the Send button back", async () => {
        replies.push(tooMany(22 * 60 + 1));
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        await pressSend();

        expect(screen.getByText("Too many sign-in emails were requested. You can request another one in 23 minutes.")).toBeTruthy();
        expect(button("Send code").disabled).toBe(true);
        // The server's sentence is not copied: the form's own text is the one that counts down.
        expect(screen.queryByText(/The server's own sentence/)).toBeNull();
    });

    it("counts down while the page is open", async () => {
        replies.push(tooMany(23 * 60));
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();
        expect(screen.getByText(/in 23 minutes\./)).toBeTruthy();

        pass(1 * SEC);
        expect(screen.getByText(/in 23 minutes\./)).toBeTruthy();       // 22:59 left - still "23"
        pass(59 * SEC);
        expect(screen.getByText(/in 22 minutes\./)).toBeTruthy();       // 22:00 left
        pass(1 * SEC);
        expect(screen.getByText(/in 22 minutes\./)).toBeTruthy();       // 21:59 left
        pass(20 * MIN);
        expect(screen.getByText(/in 2 minutes\./)).toBeTruthy();        // 1:59 left
        pass(59 * SEC);
        expect(screen.getByText(/in 1 minute\./)).toBeTruthy();         // exactly 1:00 left
        pass(59 * SEC);
        expect(screen.getByText(/in 1 minute\./)).toBeTruthy();         // one second left
        expect(button("Send code").disabled).toBe(true);
    });

    it("when the time is up the message goes and the button works again", async () => {
        replies.push(tooMany(90), sent);
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();

        pass(89 * SEC);
        expect(button("Send code").disabled).toBe(true);
        expect(screen.getByText(/in 1 minute\./)).toBeTruthy();

        pass(1 * SEC);
        expect(screen.queryByText(/Too many sign-in emails/)).toBeNull();
        expect(button("Send code").disabled).toBe(false);

        // ...and a press really asks the server again.
        await pressSend();
        expect(asked).toEqual(["user@example.com", "user@example.com"]);
        expect(await screen.findByText(/We sent a 6-digit code to/)).toBeTruthy();
    });

    it("while held back, neither the button nor Enter lets a request out", async () => {
        replies.push(tooMany(600));
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();

        fireEvent.click(button("Send code"));
        fireEvent.submit(emailInput().closest("form")!);
        pass(5 * SEC);

        expect(asked).toEqual(["user@example.com"]);
    });

    it("the time may come in the Retry-After header alone", async () => {
        replies.push({ status: 429, headers: { "Retry-After": "120" }, body: { error: "Too many sign-in emails were requested." } });
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        await pressSend();

        expect(screen.getByText(/You can request another one in 2 minutes\./)).toBeTruthy();
        expect(button("Send code").disabled).toBe(true);
    });

    it("too many wrong codes: its own sentence, the same countdown", async () => {
        replies.push(tooMany(23 * 60, "too_many_wrong_codes"));
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        await pressSend();

        expect(screen.getByText("Too many wrong codes were entered for this address. You can request a new code in 23 minutes.")).toBeTruthy();
        pass(10 * MIN);
        expect(screen.getByText(/You can request a new code in 13 minutes\./)).toBeTruthy();
        expect(button("Send code").disabled).toBe(true);
    });
});

describe("sign-in form - a refusal without a usable time", () => {

    it("shows the server's sentence as it is: no number, no countdown, the button stays usable", async () => {
        replies.push(tooMany());
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        await pressSend();

        const message = screen.getByText("Too many sign-in emails were requested. Please try again later.");
        expect(message.textContent).not.toMatch(/\d/);
        expect(button("Send code").disabled).toBe(false);
        pass(10 * MIN);
        expect(screen.getByText("Too many sign-in emails were requested. Please try again later.")).toBeTruthy();
    });

    // Which values are not believed - zero, a negative or absurd number, text - is decided in
    // `lib/retry-after.ts` (`__tests__/unit/retry-after.test.ts`). Here: what the form does then.
    it("a time that cannot be believed is treated as no time", async () => {
        replies.push({ status: 429, body: { error: "Too many sign-in emails were requested. Please try again later.", code: "too_many_emails", retryAfterSeconds: "soon" } });
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        await pressSend();

        expect(screen.getByText("Too many sign-in emails were requested. Please try again later.")).toBeTruthy();
        expect(screen.queryByText(/minute/)).toBeNull();
        expect(button("Send code").disabled).toBe(false);
    });

    it("a 429 with nothing readable in it: the old plain sentence", async () => {
        replies.push({ status: 429, body: "not json at all" });
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        await pressSend();

        expect(screen.getByText("Too many attempts. Please try again later.")).toBeTruthy();
        expect(button("Send code").disabled).toBe(false);
    });
});

describe("sign-in form - the refusal belongs to one address", () => {

    it("another address is not held back; going back to the refused one is - with the time that is left by then", async () => {
        replies.push(tooMany(30 * 60));
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();
        expect(button("Send code").disabled).toBe(true);

        typeAddress("other@example.com");
        expect(button("Send code").disabled).toBe(false);
        expect(screen.queryByText(/Too many sign-in emails/)).toBeNull();

        pass(10 * MIN);
        typeAddress("  User@Example.com ");
        expect(button("Send code").disabled).toBe(true);
        expect(screen.getByText(/in 20 minutes\./)).toBeTruthy();
    });

    it("an email sent for another address in between does not make the form forget the refused one", async () => {
        replies.push(tooMany(30 * 60), sent);
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();

        // Another address: its email goes out, the form moves to the code step...
        typeAddress("other@example.com");
        await pressSend();
        await screen.findByText(/We sent a 6-digit code to/);
        expect(screen.queryByText(/Too many sign-in emails/)).toBeNull();
        expect(button("Send a new code").disabled).toBe(false);

        // ...and back at the address step the first one is still held back.
        fireEvent.click(button("Use another email"));
        pass(5 * MIN);
        typeAddress("user@example.com");
        expect(button("Send code").disabled).toBe(true);
        expect(screen.getByText(/in 25 minutes\./)).toBeTruthy();
        expect(asked).toEqual(["user@example.com", "other@example.com"]);
    });

    it("the other address is still the server's to decide: its refusal is shown too", async () => {
        replies.push(tooMany(30 * 60), tooMany(12 * 60));
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();

        typeAddress("other@example.com");
        await pressSend();

        expect(asked).toEqual(["user@example.com", "other@example.com"]);
        expect(screen.getByText(/in 12 minutes\./)).toBeTruthy();
        expect(button("Send code").disabled).toBe(true);
    });
});

describe("sign-in form - the countdown is a convenience, the server decides", () => {

    it("a reloaded page knows nothing: the button is on, the server refuses again and the wait is shown again", async () => {
        replies.push(tooMany(30 * 60), tooMany(25 * 60));
        const first = render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();
        expect(button("Send code").disabled).toBe(true);

        // "Reload": the form starts from nothing five minutes later.
        first.unmount();
        vi.setSystemTime(START + 5 * MIN);
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        expect(button("Send code").disabled).toBe(false);

        await pressSend();

        expect(asked).toEqual(["user@example.com", "user@example.com"]);
        expect(screen.getByText(/in 25 minutes\./)).toBeTruthy();
        expect(button("Send code").disabled).toBe(true);
    });

    it("moving the device's clock forward only frees the button - the request it lets out is refused by the server", async () => {
        replies.push(tooMany(30 * 60), tooMany(29 * 60));
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();

        // The clock jumps two hours ahead; the next look at it ends the countdown.
        vi.setSystemTime(START + 120 * MIN);
        pass(1 * SEC);
        expect(button("Send code").disabled).toBe(false);

        await pressSend();

        expect(asked).toHaveLength(2);
        expect(screen.getByText(/in 29 minutes\./)).toBeTruthy();
        expect(button("Send code").disabled).toBe(true);
    });
});

describe("sign-in form - on the code step", () => {

    async function reachCodeStep() {
        replies.push(sent);
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();
        await screen.findByText(/We sent a 6-digit code to/);
    }

    it("a refused \"Send a new code\" holds that button back and shows the wait", async () => {
        await reachCodeStep();
        replies.push(tooMany(23 * 60));

        await pressSend("Send a new code");

        expect(screen.getByText(/You can request another one in 23 minutes\./)).toBeTruthy();
        expect(button("Send a new code").disabled).toBe(true);
    });

    it("the code that has already arrived can still be used: Sign in stays on and is sent", async () => {
        await reachCodeStep();
        replies.push(tooMany(23 * 60));
        await pressSend("Send a new code");
        vi.mocked(signIn).mockResolvedValue({ error: "EmailCodeInvalid", status: 401, ok: false, url: null });

        expect(button("Sign in").disabled).toBe(false);
        fireEvent.change(screen.getByPlaceholderText("6-digit code"), { target: { value: "123456" } });
        fireEvent.click(button("Sign in"));

        await waitFor(() => expect(signIn).toHaveBeenCalledWith("email-code", { redirect: false, email: "user@example.com", code: "123456" }));
        // The wait for a new email is still shown next to the answer about the code.
        expect(await screen.findByText(/That code is not right/)).toBeTruthy();
        expect(screen.getByText(/You can request another one in 23 minutes\./)).toBeTruthy();
    });

    it("when the time is up \"Send a new code\" works again", async () => {
        await reachCodeStep();
        replies.push(tooMany(60), sent);
        await pressSend("Send a new code");
        expect(button("Send a new code").disabled).toBe(true);

        pass(60 * SEC);
        expect(button("Send a new code").disabled).toBe(false);

        await pressSend("Send a new code");
        expect(await screen.findByText(/A new code is on its way/)).toBeTruthy();
    });

    // One error name stands for two limits: the tries of this code and those of the hour. The
    // form cannot tell them apart, so the text has to be true for both.
    it("too many wrong codes: the text leads to \"Send a new code\", which tells the wait when there is one", async () => {
        await reachCodeStep();
        vi.mocked(signIn).mockResolvedValue({ error: "EmailCodeLocked", status: 401, ok: false, url: null });
        fireEvent.change(codeInput(), { target: { value: "123456" } });
        fireEvent.click(button("Sign in"));

        expect(await screen.findByText('Too many wrong codes. This code no longer works. Press "Send a new code" to get another one or see how long to wait.')).toBeTruthy();
        expect(button("Sign in").disabled).toBe(true);
        expect(button("Send a new code").disabled).toBe(false);

        replies.push(tooMany(23 * 60, "too_many_wrong_codes"));
        await pressSend("Send a new code");
        expect(await screen.findByText(/You can request a new code in 23 minutes\./)).toBeTruthy();
    });
});

describe("sign-in form - the focus", () => {

    // A mouse takes the focus to the button. Without that a check here proves nothing: jsdom,
    // unlike a browser, leaves the focus in a field that is disabled.
    const press = (name: string) => { button(name).focus(); fireEvent.click(button(name)); };
    const focusIsIn = (field: () => HTMLElement) => waitFor(() => expect(document.activeElement).toBe(field()));

    it("is in the field of the step after every answer and every change of step", async () => {
        replies.push(tooMany(), sent, sent);
        vi.mocked(signIn).mockResolvedValue({ error: "EmailCodeInvalid", status: 401, ok: false, url: null });
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        press("Send code");
        await screen.findByText(/Too many sign-in emails were requested/);
        await focusIsIn(emailInput);

        press("Send code");
        await focusIsIn(codeInput);

        fireEvent.change(codeInput(), { target: { value: "123456" } });
        press("Sign in");
        await screen.findByText(/That code is not right/);
        await focusIsIn(codeInput);

        press("Send a new code");
        await screen.findByText(/A new code is on its way/);
        await focusIsIn(codeInput);

        press("Use another email");
        await focusIsIn(emailInput);
    });

    it("stays outside the form when the visitor has gone there during a request", async () => {
        replies.push(sent);
        render(<><EmailCodeSignIn /><button type="button">Elsewhere</button></>);
        typeAddress("user@example.com");

        press("Send code");
        button("Elsewhere").focus();
        await waitFor(() => expect(button("Sign in").disabled).toBe(false));

        expect(document.activeElement).toBe(button("Elsewhere"));
    });
});

// A limit's store or the database did not answer. The server refuses (503
// for the email, a refused sign-in for the code); the form says so in one
// neutral sentence - no countdown (no time is known), and nothing about the
// code being wrong (it may still be good).

describe("sign-in form - sign-in by email is temporarily unavailable", () => {
    const UNAVAILABLE = "Sign-in by email is temporarily unavailable. Please try again later.";
    const unavailable: Reply = { status: 503, body: { error: UNAVAILABLE, code: "sign_in_unavailable" } };

    it("the request for the email is answered 503: the sentence, no countdown, the button stays usable - and a later try goes through", async () => {
        replies.push(unavailable, sent);
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");

        await pressSend();

        expect(screen.getByText(UNAVAILABLE)).toBeTruthy();
        expect(screen.queryByText(/in \d+ minutes?\./)).toBeNull();
        expect(button("Send code").disabled).toBe(false);

        await pressSend();
        expect(await screen.findByText(/We sent a 6-digit code to/)).toBeTruthy();
        expect(screen.queryByText(UNAVAILABLE)).toBeNull();
    });

    it("the code cannot be checked: the same sentence - not 'wrong code' - and the form keeps the code step", async () => {
        replies.push(sent);
        render(<EmailCodeSignIn />);
        typeAddress("user@example.com");
        await pressSend();
        await screen.findByText(/We sent a 6-digit code to/);
        vi.mocked(signIn).mockResolvedValue({ error: "SignInUnavailable", status: 401, ok: false, url: null });

        fireEvent.change(screen.getByPlaceholderText("6-digit code"), { target: { value: "123456" } });
        fireEvent.click(button("Sign in"));

        expect(await screen.findByText(UNAVAILABLE)).toBeTruthy();
        expect(screen.queryByText("That code is not right. Check the latest email and try again.")).toBeNull();
        // Still on the code step, with the code in place, ready for another try.
        expect((screen.getByPlaceholderText("6-digit code") as HTMLInputElement).value).toBe("123456");
        await waitFor(() => expect(button("Sign in").disabled).toBe(false));
    });
});
