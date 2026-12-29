"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { safeCallbackUrl } from "@/lib/safe-callback-url";
import {
    savePendingGoogleLink,
    readPendingGoogleLink,
    clearPendingGoogleLink,
} from "@/lib/pending-google-link";
import {
    isSignInEmailLimitCode,
    readRetryAfterSeconds,
    signInEmailLimitMessage,
    SIGN_IN_UNAVAILABLE_MESSAGE,
    type SignInEmailLimitCode,
} from "@/lib/retry-after";

const FALLBACK = "Something went wrong. Please try again.";

// A request for a sign-in email that was refused with a waiting time: for
// which address, why, and until when (this browser's clock). It keeps the
// two "send" buttons off and the countdown on screen, nothing more - the
// server refuses on its own whatever this form believes: after a reload,
// for another address, with the device's clock changed.
type SendBlock = { address: string; code: SignInEmailLimitCode; until: number };

const sameAddress = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// `error` values returned by signIn("email-code") — see lib/auth.ts.
const SIGN_IN_ERRORS: Record<string, string> = {
    EmailCodeInvalid: "That code is not right. Check the latest email and try again.",
    EmailCodeExpired: "This code has expired. Send a new one.",
    EmailCodeLocked:  "Too many wrong codes. This code no longer works. Press \"Send a new code\" to get another one or see how long to wait.",
    RateLimit:        "Too many attempts. Please try again later.",
    // The code could not be checked at all (a limit's store or the database
    // did not answer). Nothing about the code itself: it may still be good.
    SignInUnavailable: SIGN_IN_UNAVAILABLE_MESSAGE,
};
// After these the current code can no longer work — point at "Send a new code".
const NEEDS_NEW_CODE = new Set(["EmailCodeExpired", "EmailCodeLocked"]);

/**
 * Passwordless sign-in form: ask for the address, then for the 6-digit code
 * from the email. The same email also carries a link (see
 * <EmailLinkSignIn>); whichever is used first switches the other off.
 *
 * Also the second half of a Google sign-in whose address Google does not
 * host: the page is then opened with `?email=…&googleLink=…`, the address
 * is fixed, and confirming it with the code links that Google account.
 */
export function EmailCodeSignIn() {
    const searchParams  = useSearchParams();
    const callbackUrl   = safeCallbackUrl(searchParams.get("callbackUrl"));
    const pendingGoogle = searchParams.get("googleLink");
    const presetEmail   = pendingGoogle ? (searchParams.get("email") ?? "") : "";

    const [step, setStep]         = useState<"email" | "code">("email");
    const [email, setEmail]       = useState(presetEmail);
    const [code, setCode]         = useState("");
    const [error, setError]       = useState("");
    const [notice, setNotice]     = useState("");
    const [busy, setBusy]         = useState(false);
    const [codeDead, setCodeDead] = useState(false);
    const [sendBlock, setSendBlock] = useState<SendBlock | null>(null);
    const [clock, setClock]         = useState(() => Date.now());
    const field = useRef<HTMLInputElement>(null);

    // A browser takes the focus from a control that is disabled, as all of them are during a
    // request, and `autoFocus` does not act on the second step: React keeps the same <input>.
    // So the field gets the focus back here, unless the visitor has moved on to something
    // outside the form.
    useLayoutEffect(() => {
        const active = document.activeElement;
        const movedAway = active !== null && active !== document.body && !field.current?.form?.contains(active);
        if (!busy && !movedAway) field.current?.focus();
    }, [busy, step]);

    // Keep the pending Google sign-in where the emailed link's tab can find
    // it too (see lib/pending-google-link.ts).
    useEffect(() => {
        if (pendingGoogle) savePendingGoogleLink(pendingGoogle);
    }, [pendingGoogle]);

    // While a refusal is remembered, look at the clock once a second: the
    // text counts down, and when the time is up the refusal is forgotten -
    // the message goes and the buttons work again.
    useEffect(() => {
        if (!sendBlock) return;
        const tick = () => {
            const now = Date.now();
            if (now >= sendBlock.until) setSendBlock(null);
            else setClock(now);
        };
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
    }, [sendBlock]);

    // The refusal was for one address. Another address is not held back
    // here - if it is closed too, the server says so.
    const blockSecondsLeft = sendBlock && sameAddress(sendBlock.address, email)
        ? Math.ceil((sendBlock.until - clock) / 1000)
        : 0;
    const sendBlocked   = blockSecondsLeft > 0;
    const sendBlockText = sendBlock && sendBlocked ? signInEmailLimitMessage(sendBlock.code, blockSecondsLeft) : "";

    async function sendCode(isResend: boolean) {
        if (sendBlocked) return;
        const address = email.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
            setError("Please enter a valid email address.");
            return;
        }
        setBusy(true);
        setError("");
        setNotice("");

        try {
            const res = await fetch("/api/email-signin/request", {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    JSON.stringify({ email: address, callbackUrl }),
            });
            if (!res.ok) {
                const data = (await res.json().catch(() => null)) as
                    { error?: unknown; code?: unknown; retryAfterSeconds?: unknown } | null;
                // A refusal that says how long it lasts: remember it and
                // count down. One without a usable time is shown as it is -
                // no number is made up here.
                const seconds = res.status === 429
                    ? readRetryAfterSeconds(data?.retryAfterSeconds) ?? readRetryAfterSeconds(res.headers.get("Retry-After"))
                    : null;
                if (seconds !== null) {
                    const now = Date.now();
                    const code = data?.code;
                    setClock(now);
                    setSendBlock({
                        address,
                        code:  isSignInEmailLimitCode(code) ? code : "too_many_emails",
                        until: now + seconds * 1000,
                    });
                    return;
                }
                setError(
                    typeof data?.error === "string"
                        ? data.error
                        : res.status === 429 ? "Too many attempts. Please try again later." : FALLBACK,
                );
                return;
            }
            // Only a confirmed send moves on to the code step. A refusal
            // remembered for ANOTHER address stays remembered: going back
            // to that address is held back again.
            setEmail(address);
            setCode("");
            setCodeDead(false);
            setStep("code");
            if (isResend) setNotice("A new code is on its way. The previous one no longer works.");
        } catch {
            setError(FALLBACK);
        } finally {
            setBusy(false);
        }
    }

    async function submitCode(e: React.FormEvent) {
        e.preventDefault();
        if (code.length !== 6) {
            setError("Enter the 6-digit code from the email.");
            return;
        }
        setBusy(true);
        setError("");
        setNotice("");

        try {
            // signIn() serializes every option as text, so an absent value
            // must be left out rather than passed as undefined.
            const googleLink = pendingGoogle ?? readPendingGoogleLink();
            const res = await signIn("email-code", {
                redirect: false,
                email,
                code,
                ...(googleLink ? { googleLink } : {}),
            });
            if (!res || res.error) {
                const key = res?.error ?? "";
                setError(SIGN_IN_ERRORS[key] ?? FALLBACK);
                if (NEEDS_NEW_CODE.has(key)) setCodeDead(true);
                setBusy(false);
                return;
            }
            clearPendingGoogleLink();
            // Full navigation: the new session cookie must reach the server.
            window.location.assign(callbackUrl ?? "/auth/redirect");
        } catch {
            setError(FALLBACK);
            setBusy(false);
        }
    }

    const inputClass = "login-field h-12 rounded-xl border-zinc-700 bg-zinc-900/90 px-4 text-white placeholder:text-zinc-500 focus-visible:border-amber-400 focus-visible:ring-1 focus-visible:ring-amber-400 focus-visible:ring-offset-0";
    const primaryClass = "h-12 w-full rounded-xl bg-amber-400 text-[0.95rem] font-semibold text-black hover:bg-amber-300";
    const textClass = "text-[0.95rem] text-zinc-300 text-pretty";
    const noteClass = "text-sm text-zinc-400 text-pretty";
    const linkClass = "text-zinc-300 transition-colors hover:text-amber-400 disabled:opacity-50 disabled:hover:text-zinc-300";

    const messages = (
        <>
            {error && <p className="text-sm text-red-400 text-pretty">{error}</p>}
            {sendBlockText && <p className="text-sm text-red-400 text-pretty">{sendBlockText}</p>}
            {notice && <p className="text-sm text-zinc-300 text-pretty">{notice}</p>}
        </>
    );

    const googleNotice = pendingGoogle && (
        <p className={textClass}>
            One more step. Google signed you in as{" "}
            <span className="[overflow-wrap:anywhere] text-amber-400">{presetEmail}</span>, but this address is not
            hosted by Google, so we need to confirm it is yours. We&apos;ll email you a code - after
            that, signing in with Google works right away.
        </p>
    );

    if (step === "email") {
        return (
            <form
                onSubmit={(e) => { e.preventDefault(); void sendCode(false); }}
                className="grid gap-3"
                noValidate
            >
                {googleNotice}
                <Input
                    ref={pendingGoogle ? undefined : field}
                    type="email"
                    placeholder="Email"
                    autoComplete="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    className={inputClass}
                    disabled={busy}
                    readOnly={Boolean(pendingGoogle)}
                    // eslint-disable-next-line jsx-a11y/no-autofocus -- the only field of a page that exists to sign in
                    autoFocus={!pendingGoogle}
                />
                {messages}
                <Button type="submit" disabled={busy || sendBlocked} className={primaryClass}>
                    {busy ? "Sending..." : "Send code"}
                </Button>
                {!pendingGoogle && (
                    <p className={noteClass}>
                        We&apos;ll email you a 6-digit code and a sign-in link. No password needed - a new
                        address gets an account on the first sign-in.
                    </p>
                )}
            </form>
        );
    }

    return (
        <form onSubmit={(e) => void submitCode(e)} className="grid gap-3" noValidate>
            <p className={textClass}>
                We sent a 6-digit code to <span className="[overflow-wrap:anywhere] text-amber-400">{email}</span>. It works
                for 10 minutes.
            </p>
            <Input
                ref={field}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit code"
                maxLength={6}
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className={`${inputClass} login-code`}
                disabled={busy}
            />
            {messages}
            {/* Not held back by a refused "send": a code that has already arrived can still be used. */}
            <Button type="submit" disabled={busy || codeDead} className={primaryClass}>
                {busy ? "Please wait..." : "Sign in"}
            </Button>
            <div className="flex justify-between text-sm">
                <button
                    type="button"
                    onClick={() => void sendCode(true)}
                    disabled={busy || sendBlocked}
                    className={linkClass}
                >
                    Send a new code
                </button>
                {!pendingGoogle && (
                    <button
                        type="button"
                        onClick={() => { setStep("email"); setCode(""); setError(""); setNotice(""); setCodeDead(false); }}
                        disabled={busy}
                        className={linkClass}
                    >
                        Use another email
                    </button>
                )}
            </div>
            <p className={noteClass}>
                The email also has a &quot;Sign in&quot; button - it signs in on the device where you press it.
            </p>
        </form>
    );
}
