import type { Metadata } from "next";
import Link from "next/link";
import { Container } from "@/components/ui/container";
import { ShieldCheck } from "lucide-react";

export const metadata: Metadata = {
    title: "Privacy Policy | Movie Nest",
    description: "Privacy Policy for Movie Nest - how we collect, use, and protect your data.",
};

export default function PrivacyPage() {
    return (
        <div className="flex flex-col h-full overflow-y-auto bg-indigo-100 dark:bg-transparent">
            <Container className="px-4 sm:px-6 lg:px-8 pt-8 pb-16 max-w-2xl">

                <Link
                    href="/"
                    className="text-sm text-zinc-500 dark:text-zinc-400 hover:underline inline-block mb-4"
                >
                    ← Back to Home
                </Link>

                <div className="flex items-center gap-3 mb-8">
                    <ShieldCheck className="w-7 h-7 text-indigo-700 dark:text-amber-400 shrink-0" />
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Privacy Policy</h1>
                </div>

                <div className="space-y-8 text-sm text-gray-700 dark:text-zinc-300 leading-relaxed">

                    <section>
                        <p>
                            Movie Nest (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;) operates the Movie Nest web application.
                            This Privacy Policy explains what personal data we collect, how we use it, and the
                            choices you have regarding your information.
                        </p>
                        <p className="mt-3">
                            By using this application, you agree to the practices described below.
                        </p>
                    </section>

                    {/* ── 1. Data We Collect ─────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            1. Data We Collect
                        </h2>
                        <p className="mb-3">
                            We collect only the minimum data required to operate the service:
                        </p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Email address</strong> - used
                                to identify your account and to send you sign-in codes and account emails.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Sign-in method</strong> - whether
                                a Google account is linked to your Movie Nest account.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Name and profile picture address</strong> - if
                                you sign in with Google, the name and the address of the profile picture that
                                Google provides. You can also set a nickname yourself.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Region</strong> - a country
                                code, used to show where a title can be watched. It is set from the time zone
                                of your browser.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Movie and series library entries</strong> - the
                                titles you add to your Nest and Planned list, along with watchlist flags you set.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Basic account metadata</strong> - account
                                creation timestamp.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Sign-in sessions</strong> - for
                                each browser you sign in from we keep a record of that session: the general name
                                of its operating system and browser (for example &quot;Windows&quot; and
                                &quot;Chrome&quot;), the time you signed in and the time of your last activity.
                                This is what lets a session be ended on our side when you sign out. We do not
                                keep your IP address, your location or the full technical description your
                                browser sends for this purpose. A session ends when you sign out, after 14 days
                                without activity, and in any case 30 days after you signed in. Its record is
                                deleted when you sign out; records of sessions that ended on their own are
                                removed automatically afterwards, and all of them are deleted with your account.
                                You can see your active sessions in Settings and sign out of any of them, or
                                of all of them at once.
                            </li>
                        </ul>
                    </section>

                    {/* ── 2. Data We Do NOT Collect ──────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            2. Data We Do Not Collect
                        </h2>
                        <p className="mb-3">We do not collect, store, or process:</p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>Payment or billing information</li>
                            <li>Precise location data (GPS position, street address). The only location-related
                                item we keep is the country-level region described above.</li>
                            <li>Behavioral analytics or tracking data</li>
                            <li>Advertising identifiers or third-party tracking cookies</li>
                            <li>Device fingerprints or browsing history outside this application</li>
                        </ul>
                    </section>

                    {/* ── 3. Google Sign-In ──────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            3. Google Sign-In
                        </h2>
                        <p className="mb-3">
                            Movie Nest supports signing in with Google via OAuth 2.0. If you choose
                            to sign in with Google:
                        </p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>
                                We request only the standard <strong className="text-gray-900 dark:text-zinc-100">openid</strong>,{" "}
                                <strong className="text-gray-900 dark:text-zinc-100">email</strong>, and{" "}
                                <strong className="text-gray-900 dark:text-zinc-100">profile</strong> scopes from Google.
                            </li>
                            <li>
                                We access your verified email address and basic profile information provided by Google (such as your name and profile picture) only for account identification purposes.
                                We do not access your Google Drive, Contacts, Calendar, or any other Google service.
                            </li>
                            <li>
                                Your Google account is linked to your Movie Nest account the first time you
                                sign in with it. If its email address is not hosted by Google, we first ask
                                you to confirm that address with a code sent to it.
                            </li>
                            <li>
                                We do not store Google access tokens, refresh tokens or ID tokens. What
                                we keep from Google is the identifier of your Google account (to recognise
                                you on later sign-ins), your name and the address of your profile picture.
                            </li>
                        </ul>
                    </section>

                    {/* ── 4. Sign-In and Account Emails ──────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            4. Sign-In and Account Emails
                        </h2>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>A sign-in email is sent only when a sign-in is requested for your address.
                                It contains a one-time code and a sign-in link.</li>
                            <li>The code and the link expire after <strong className="text-gray-900 dark:text-zinc-100">10 minutes</strong> and
                                can only be used once. Using one switches the other off.</li>
                            <li>Requesting a new sign-in email immediately invalidates the previous one.</li>
                            <li>If you did not request a sign-in email, you can safely ignore it.
                                Nobody can sign in without the code or the link.</li>
                            <li>Deleting your account is confirmed by a link sent to your email.
                                That link expires after <strong className="text-gray-900 dark:text-zinc-100">30 minutes</strong>.</li>
                        </ul>
                    </section>

                    {/* ── 5. How We Use Your Data ───────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            5. How We Use Your Data
                        </h2>
                        <p className="mb-3">Your data is used exclusively to:</p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>Authenticate you and maintain your session securely</li>
                            <li>Store and retrieve your personal movie and series collection</li>
                            <li>Enable your Planned list and Watchlist functionality</li>
                            <li>Send sign-in codes and the account emails you request</li>
                        </ul>
                        <p className="mt-3">
                            We do not use your data for advertising, profiling, or any purpose beyond
                            operating the service for you.
                        </p>
                        <p className="mt-3">
                            We use essential authentication cookies required to maintain secure login sessions.
                            These cookies are necessary for the application to function and cannot be disabled.
                        </p>
                    </section>

                    {/* ── 6. Data Sharing ───────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            6. Data Sharing
                        </h2>
                        <p>
                            We do not sell or rent your personal data, and we do not give it to third parties
                            for their own use.
                            Movie and series metadata is sourced from{" "}
                            <a
                                href="https://www.themoviedb.org"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                            >
                                The Movie Database (TMDB)
                            </a>
                            ; we send none of your account data to TMDB.
                        </p>
                        <p className="mt-3">
                            To work, the service relies on a few outside services, and your browser
                            contacts some of them directly:
                        </p>
                        <ul className="list-disc list-outside ml-5 mt-3 space-y-2">
                            <li>Sign-in and account emails are delivered through an email provider, which
                                processes your email address to deliver them.</li>
                            <li>If you choose Google sign-in, Google handles that sign-in.</li>
                            <li>Your browser loads posters from TMDB and a font from Google Fonts, and the
                                YouTube player when you play a trailer. As with any website, those services
                                see your IP address when your browser asks them for that content.</li>
                        </ul>
                    </section>

                    {/* ── 7. Security ───────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            7. Security
                        </h2>
                        <p className="mb-3">
                            We take reasonable steps to protect your data:
                        </p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>Movie Nest accounts have no passwords. You sign in with a one-time code or link
                                sent to your email, or with Google.</li>
                            <li>Sign-in codes and links are cryptographically random, stored only as hashes,
                                and expire after 10 minutes.</li>
                            <li>All authenticated routes are protected by session-based access control enforced
                                at the server level. Signing out ends your session on our servers, not only
                                in your browser.</li>
                            <li>A Google account on an address that Google does not host is linked only after
                                that address is confirmed with an emailed code.</li>
                            <li>To prevent abuse, we use your IP address, email address, or account identifier
                                to apply request limits. Rate-limit records store keyed hashes (HMAC-SHA-256),
                                not the original identifiers. Expired records are deleted periodically; removal
                                may be delayed while the application is not running.</li>
                        </ul>
                        <p className="mt-3">
                            Your data is stored on secure servers and processed only for the purpose of
                            operating the application.
                        </p>
                    </section>

                    {/* ── 8. Your Rights ────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            8. Your Rights and Choices
                        </h2>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Update your data</strong> - you
                                can manage your account information from the Settings page.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Google link</strong> - the
                                link to your Google account cannot be removed on its own. Deleting your
                                account removes it together with all your data.
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Delete your account</strong> - you
                                can delete your account and all associated data yourself from the Settings
                                page. Deletion is confirmed by a link sent to your email, is permanent and
                                cannot be undone.
                            </li>
                        </ul>
                    </section>

                    {/* ── 9. Contact ────────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            9. Contact
                        </h2>
                        <p>
                            If you have any questions about this Privacy Policy or how your data is handled,
                            please contact us at{" "}
                            <a
                                href="mailto:homemovienest@gmail.com"
                                className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                            >
                                homemovienest@gmail.com
                            </a>
                            .
                        </p>
                    </section>

                    {/* ── Footer ────────────────────────────────────────────── */}
                    <p className="text-xs text-zinc-400 dark:text-zinc-500 border-t border-gray-100 dark:border-zinc-800 pt-6">
                        Last updated: December 2026
                    </p>

                </div>
            </Container>
        </div>
    );
}
