"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { leaveThroughSessionExpired, logOutEverywhere } from "@/lib/log-out";
import { formatExactTime, formatLastActive } from "@/lib/format-last-active";
import { BrowserIcon, OsIcon } from "@/components/device-icons";

/**
 * "Active sessions" in Settings: the browsers this account is signed in
 * from, with a way to end any other one, or all of them. Everything shown
 * comes from `GET /api/account/sessions` and is read again after every
 * action - the list is never worked out locally.
 *
 * Two rules shape the error handling:
 *
 *  - A 503, or no answer at all, to a request that ends a session leaves
 *    the outcome UNKNOWN: the request may have been carried out, or may
 *    still be a moment later. So the message never says the session "is
 *    still active" - it says the result could not be confirmed, and the
 *    list is read again.
 *  - Nothing here signs this browser out on its own. On a 401 the page is
 *    handed to /session-expired, which checks once more and removes the
 *    cookie only of a session that really has ended.
 */

type Session = {
    id: string;
    os: string;
    browser: string;
    createdAt: string;
    lastActiveAt: string;
    isCurrent: boolean;
};

type View =
    | { status: "loading" }
    | { status: "failed" }
    | { status: "ready"; count: number; sessions: Session[]; loadedAt: Date };

type Notice = { tone: "success" | "info" | "warning"; text: string } | null;

/** What reading the list came to. "left" = the browser is on its way out of the page. */
type LoadOutcome = "ready" | "failed" | "left";

const SESSIONS_URL = "/api/account/sessions";

const deviceName = (session: Session) => `${session.os} · ${session.browser}`;
const sessionWord = (count: number) => `${count} session${count === 1 ? "" : "s"}`;

function isSessionList(body: unknown): body is { count: number; sessions: Session[] } {
    const candidate = body as { count?: unknown; sessions?: unknown } | null;
    return typeof candidate?.count === "number" && Array.isArray(candidate.sessions);
}

// On a phone-width screen the buttons are taller than the usual small
// button: the app is drawn at a reduced scale there, and the small size
// comes out too low for a finger.
const TOUCH_HEIGHT = "h-11 sm:h-9";

// Up to this many sessions are simply shown. With more, the list is as high
// as its first seven rows really are and the rest is reached by scrolling it.
const VISIBLE_SESSIONS = 7;

// Measuring has to happen before the browser paints, or the long list would
// flash; on the server there is nothing to measure (and nothing is run).
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const NOTICE_STYLE: Record<NonNullable<Notice>["tone"], string> = {
    success: "text-emerald-700 dark:text-emerald-400",
    info:    "text-zinc-600 dark:text-zinc-300",
    warning: "text-amber-700 dark:text-amber-400",
};

export function ActiveSessions() {
    const [view, setView]             = useState<View>({ status: "loading" });
    const [notice, setNotice]         = useState<Notice>(null);
    const [busy, setBusy]             = useState(false);
    const [toEnd, setToEnd]           = useState<Session | null>(null);
    const [confirmAll, setConfirmAll] = useState(false);
    // A second press can arrive before the re-render that disables the
    // button; the ref is what actually stops it.
    const inFlight  = useRef(false);
    const noticeRef = useRef<HTMLParagraphElement>(null);
    // The button that opened the confirmation, to give the keyboard focus
    // back to. The dialogs are opened from code, not through a dialog
    // trigger, so the dialog cannot know it by itself.
    const openerRef = useRef<HTMLElement | null>(null);
    // Settled once the confirmation is completely gone. While it is closing
    // the rest of the page is still hidden from screen readers, so a result
    // message shown in that moment might never be announced.
    const dialogGone = useRef<{ promise: Promise<void>; settle: () => void } | null>(null);

    function waitForDialogToClose(): Promise<void> {
        let settle!: () => void;
        const promise = new Promise<void>((resolve) => { settle = resolve; });
        dialogGone.current = { promise, settle };
        // Never hold a result back for long if the dialog fails to report.
        return Promise.race([promise, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
    }

    function onDialogClosed(event: Event) {
        event.preventDefault();
        openerRef.current?.focus();
        dialogGone.current?.settle();
        dialogGone.current = null;
    }

    const load = useCallback(async (): Promise<LoadOutcome> => {
        let response: Response;
        try {
            response = await fetch(SESSIONS_URL, { cache: "no-store" });
        } catch {
            setView({ status: "failed" });
            return "failed";
        }
        if (response.status === 401) {
            leaveThroughSessionExpired();
            return "left";
        }
        const body: unknown = response.ok ? await response.json().catch(() => null) : null;
        if (!isSessionList(body)) {
            setView({ status: "failed" });
            return "failed";
        }
        setView({ status: "ready", count: body.count, sessions: body.sessions, loadedAt: new Date() });
        return "ready";
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    // After an action the button that was pressed may be gone (its row was
    // removed), so the keyboard focus goes to the message about the result.
    useEffect(() => {
        if (notice) noticeRef.current?.focus();
    }, [notice]);

    // The list shows at most VISIBLE_SESSIONS rows. Its height is measured,
    // not chosen: the distance from the first row to the first row that must
    // NOT be seen, however the text wraps. Measured again whenever the list
    // or one of those rows changes size.
    const headingId = useId();
    const listRef   = useRef<HTMLUListElement>(null);
    const scrolls   = view.status === "ready" && view.sessions.length > VISIBLE_SESSIONS;
    useBrowserLayoutEffect(() => {
        const list = listRef.current;
        if (!list) return;
        const fit = () => {
            const first       = list.children[0] as HTMLElement | undefined;
            const firstHidden = list.children[VISIBLE_SESSIONS] as HTMLElement | undefined;
            if (!first || !firstHidden) {
                list.style.maxHeight = "";
                return;
            }
            // Read as drawn, to a fraction of a pixel (`offsetTop` is whole
            // pixels, and off by more than one where the page is drawn at a
            // reduced scale - which this app is). A drawn distance is then
            // brought back to the units a height is written in.
            const drawn  = firstHidden.getBoundingClientRect().top - first.getBoundingClientRect().top;
            const zoom   = (list as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom;
            const width  = list.getBoundingClientRect().width;
            const scale  = typeof zoom === "number" && zoom > 0
                ? zoom
                : list.offsetWidth > 0 && width > 0 ? width / list.offsetWidth : 1;
            // The limit is set on the list's whole box, and the list has a
            // border of its own: the dividing line the block draws above it.
            // Without adding it the seventh row would lose that much.
            const style   = getComputedStyle(list);
            const borders = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
            const rows    = drawn / scale;
            const height  = Math.round((rows + borders) * 100) / 100;
            list.style.maxHeight = rows > 0 ? `${height}px` : "";
        };
        fit();
        if (typeof ResizeObserver === "undefined") {
            window.addEventListener("resize", fit);
            return () => window.removeEventListener("resize", fit);
        }
        const observer = new ResizeObserver(fit);
        observer.observe(list);
        for (const row of Array.from(list.children).slice(0, VISIBLE_SESSIONS + 1)) observer.observe(row);
        return () => observer.disconnect();
    }, [view]);

    async function checkAgain() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setNotice(null);
        setView({ status: "loading" });
        await load();
        inFlight.current = false;
        setBusy(false);
    }

    async function endSession(session: Session) {
        if (inFlight.current) return;
        inFlight.current = true;
        const dialogClosed = waitForDialogToClose();
        setBusy(true);
        setNotice(null);

        const name = deviceName(session);
        let status: number | null;
        try {
            const response = await fetch(`${SESSIONS_URL}/${encodeURIComponent(session.id)}`, { method: "DELETE" });
            status = response.status;
        } catch {
            status = null;
        }

        if (status === 401) {
            leaveThroughSessionExpired();
            return;
        }

        let next: Notice;
        if (status === 200) {
            next = { tone: "success", text: `Signed out of ${name}.` };
        } else if (status === 404) {
            next = { tone: "info", text: `${name} had already been signed out.` };
        } else if (status === 409) {
            next = { tone: "info", text: "That is the session you are using right now. Use Log out in the menu to end it." };
        } else if (status === 403) {
            next = { tone: "warning", text: "The request was refused. Reload the page and try again." };
        } else {
            // 503, something unexpected, or no answer: the outcome is unknown.
            next = { tone: "warning", text: `We couldn't confirm whether ${name} was signed out.` };
        }

        const outcome = await load();
        if (outcome === "left") return;
        if (next.tone === "warning" && status !== 403) {
            next = {
                tone: "warning",
                text: outcome === "ready"
                    ? `${next.text} The list shows what the server reports right now - if that session is on it, try again.`
                    : `${next.text} The list can't be loaded at the moment either - check again in a minute.`,
            };
        }
        await dialogClosed;
        setNotice(next);
        inFlight.current = false;
        setBusy(false);
    }

    async function endAllSessions() {
        if (inFlight.current) return;
        inFlight.current = true;
        const dialogClosed = waitForDialogToClose();
        setBusy(true);
        setNotice(null);

        const result = await logOutEverywhere();
        // The browser is leaving the page: stay busy so nothing can be
        // pressed in the meantime.
        if (result.ok || result.reason === "session-ended") return;

        // Unconfirmed. Nothing was cleared; find out what is true now.
        const outcome = await load();
        if (outcome === "left") return;
        await dialogClosed;
        setNotice({
            tone: "warning",
            text: outcome === "ready"
                ? "We couldn't confirm that all sessions were signed out. The list shows what the server reports right now - you can try again."
                : "We couldn't confirm that all sessions were signed out, and the list can't be loaded at the moment. Check again in a minute.",
        });
        inFlight.current = false;
        setBusy(false);
    }

    return (
        <div
            className="rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 divide-y divide-gray-100 dark:divide-zinc-800"
            aria-busy={view.status === "loading" || busy}
        >
            <div className="px-4 py-3 flex items-center justify-between gap-3">
                <h3 id={headingId} className="text-sm font-medium text-gray-700 dark:text-zinc-300">Active sessions</h3>
                {view.status === "ready" && (
                    <span className="text-sm text-gray-900 dark:text-white tabular-nums">{sessionWord(view.count)}</span>
                )}
            </div>

            {notice && (
                <p
                    ref={noticeRef}
                    tabIndex={-1}
                    role={notice.tone === "warning" ? "alert" : "status"}
                    className={`px-4 py-3 text-xs outline-none ${NOTICE_STYLE[notice.tone]}`}
                >
                    {notice.text}
                </p>
            )}

            {view.status === "loading" && (
                <p className="px-4 py-4 text-xs text-zinc-500 dark:text-zinc-400" role="status">
                    Loading sessions...
                </p>
            )}

            {view.status === "failed" && (
                <div className="px-4 py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    {/* Deliberately says nothing about being signed in: this
                        state can follow a "sign out from all devices" whose
                        outcome is unknown, and then nobody knows that. */}
                    <p className="text-xs text-zinc-500 dark:text-zinc-400" role="alert">
                        We couldn&apos;t load your sessions right now.
                    </p>
                    <Button type="button" variant="outline" size="sm" className={TOUCH_HEIGHT} onClick={checkAgain} disabled={busy}>
                        Check again
                    </Button>
                </div>
            )}

            {view.status === "ready" && view.sessions.length === 0 && (
                <div className="px-4 py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">No active sessions to show.</p>
                    <Button type="button" variant="outline" size="sm" className={TOUCH_HEIGHT} onClick={checkAgain} disabled={busy}>
                        Check again
                    </Button>
                </div>
            )}

            {view.status === "ready" && view.sessions.length > 0 && (
                // Only this list scrolls; the heading, the messages and "Sign
                // out from all devices" stay put. While it scrolls it can take
                // the keyboard focus so the arrow keys move it; Tab still goes
                // from button to button.
                <ul
                    ref={listRef}
                    aria-labelledby={headingId}
                    tabIndex={scrolls ? 0 : undefined}
                    className="relative overflow-y-auto [scrollbar-width:thin] [scrollbar-color:#c0c0c0_transparent] dark:[scrollbar-color:#3f3f46_transparent] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 dark:focus-visible:ring-amber-400"
                >
                    {view.sessions.map((session) => (
                        <li
                            key={session.id}
                            className="px-4 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-t first:border-t-0 border-gray-100 dark:border-zinc-800"
                        >
                            <div className="min-w-0">
                                {/* The same words as `deviceName`, each with its mark in
                                    front. The marks are decoration, hidden from screen
                                    readers; the text of the line is still exactly
                                    "Windows · Chrome". */}
                                <p className="text-sm font-medium text-gray-800 dark:text-zinc-200 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                    <OsIcon os={session.os} />
                                    {session.os}{" · "}
                                    <BrowserIcon browser={session.browser} />
                                    {session.browser}
                                </p>
                                <p
                                    className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5"
                                    title={`Signed in ${formatExactTime(session.createdAt)}. Last active ${formatExactTime(session.lastActiveAt)}.`}
                                >
                                    {session.isCurrent
                                        ? "Current session · Active now"
                                        : formatLastActive(session.lastActiveAt, view.loadedAt)}
                                </p>
                            </div>
                            {session.isCurrent ? (
                                <span className="self-start sm:self-auto shrink-0 text-xs font-medium px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 dark:bg-amber-400/10 dark:text-amber-400">
                                    Current
                                </span>
                            ) : (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className={`self-start sm:self-auto shrink-0 ${TOUCH_HEIGHT}`}
                                    onClick={(event) => { openerRef.current = event.currentTarget; setToEnd(session); }}
                                    disabled={busy}
                                    aria-label={`Sign out of ${deviceName(session)}`}
                                >
                                    Sign out
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}

            <div className="px-4 py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Ends every session of your account, this one included.
                </p>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={`shrink-0 ${TOUCH_HEIGHT}`}
                    onClick={(event) => { openerRef.current = event.currentTarget; setConfirmAll(true); }}
                    disabled={busy || view.status === "loading"}
                >
                    Sign out from all devices
                </Button>
            </div>

            <AlertDialog open={toEnd !== null} onOpenChange={(open) => { if (!open) setToEnd(null); }}>
                <AlertDialogContent
                    className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700"
                    onCloseAutoFocus={onDialogClosed}
                >
                    <AlertDialogHeader>
                        <AlertDialogTitle className="text-gray-900 dark:text-white">Sign out of this session?</AlertDialogTitle>
                        <AlertDialogDescription className="text-gray-600 dark:text-zinc-400">
                            {toEnd ? deviceName(toEnd) : ""} will be signed out of Movie Nest and will have to sign in again.
                            Your other sessions stay signed in.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 hover:bg-gray-200 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700">
                            Cancel
                        </AlertDialogCancel>
                        <AlertDialogAction
                            className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-300"
                            onClick={() => { if (toEnd) void endSession(toEnd); }}
                        >
                            Sign out
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <AlertDialog open={confirmAll} onOpenChange={setConfirmAll}>
                <AlertDialogContent
                    className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-700"
                    onCloseAutoFocus={onDialogClosed}
                >
                    <AlertDialogHeader>
                        <AlertDialogTitle className="text-gray-900 dark:text-white">Sign out from all devices?</AlertDialogTitle>
                        <AlertDialogDescription className="text-gray-600 dark:text-zinc-400">
                            This ends every session of your account, including the one you are using now.
                            You will have to sign in again, here and on every other device.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 hover:bg-gray-200 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700">
                            Cancel
                        </AlertDialogCancel>
                        <AlertDialogAction
                            className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-300"
                            onClick={() => void endAllSessions()}
                        >
                            Sign out everywhere
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
