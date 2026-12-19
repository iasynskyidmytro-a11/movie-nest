import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Container } from "@/components/ui/container";
import { ScrollText } from "lucide-react";

export const metadata: Metadata = {
    title: "Terms of Service | Movie Nest",
    description: "Terms of Service for Movie Nest - the rules and conditions for using the service.",
};

export default function TermsPage() {
    return (
        <div className="flex flex-col h-full overflow-y-auto bg-indigo-100 dark:bg-transparent">
            <Container className="px-4 sm:px-6 lg:px-8 pt-8 pb-16">

                <Link
                    href="/"
                    className="text-sm text-zinc-500 dark:text-zinc-400 hover:underline inline-block mb-4"
                >
                    ← Back to Home
                </Link>

                <div className="flex items-center gap-3 mb-8">
                    <ScrollText className="w-7 h-7 text-indigo-700 dark:text-amber-400 shrink-0" />
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Terms of Service</h1>
                </div>

                <div className="space-y-8 text-sm text-gray-700 dark:text-zinc-300 leading-relaxed">

                    {/* ── Introduction ──────────────────────────────────────── */}
                    <section>
                        <p>
                            Welcome to Movie Nest. By accessing or using this application, you agree
                            to be bound by these Terms of Service. Please read them carefully before using
                            the service.
                        </p>
                        <p className="mt-3">
                            Movie Nest provides a personal movie and series collection tracking
                            experience. You can build a private library, manage a planned-to-watch list, and discover
                            new titles - all in one place.
                        </p>
                    </section>

                    {/* ── 1. Accounts ───────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            1. Accounts
                        </h2>
                        <p className="mb-3">
                            To use Movie Nest you need an account. It is created the first time you
                            sign in. Whoever controls your email account or your linked Google account
                            can sign in to your Movie Nest account, so you are responsible for keeping
                            them secure.
                        </p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>
                                You sign in with a one-time code or link sent to your email address,
                                or with Google Sign-In. There are no passwords.
                            </li>
                            <li>
                                You are responsible for all activity that occurs under your account.
                            </li>
                            <li>
                                If you believe your account has been compromised, please contact us
                                immediately at{" "}
                                <a
                                    href="mailto:homemovienest@gmail.com"
                                    className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                                >
                                    homemovienest@gmail.com
                                </a>
                                .
                            </li>
                        </ul>
                    </section>

                    {/* ── 2. Acceptable Use ─────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            2. Acceptable Use
                        </h2>
                        <p className="mb-3">
                            You agree to use Movie Nest only for its intended personal collection
                            tracking purposes. You must not:
                        </p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>Attempt to gain unauthorized access to any part of the service or its infrastructure.</li>
                            <li>Use automated tools, bots, or scripts to scrape, crawl, or extract data from the service.</li>
                            <li>Interfere with or disrupt the availability or performance of the service for other users.</li>
                            <li>Use the service in any way that violates applicable laws or regulations.</li>
                            <li>Copy, modify, or redistribute the application or its source code, except where its license or the law allows it.</li>
                        </ul>
                    </section>

                    {/* ── 3. User Content ───────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            3. User Content
                        </h2>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>
                                You retain full control over your personal movie library, planned list, and
                                watchlist entries. You may add or remove titles at any time.
                            </li>
                            <li>
                                The service stores only the library metadata you create - such as which
                                titles you have added and how you have organized them.
                            </li>
                            <li>
                                Movie and series metadata (titles, posters, ratings, descriptions) is
                                sourced from The Movie Database (TMDB). We make no ownership claim over
                                this external data.
                            </li>
                        </ul>
                    </section>

                    {/* ── 4. Service Availability ───────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            4. Service Availability
                        </h2>
                        <p className="mb-3">
                            Movie Nest is provided on a best-effort basis. We reserve the right to:
                        </p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>Modify, update, or discontinue any feature of the service at any time.</li>
                            <li>Perform scheduled or unscheduled maintenance that may temporarily affect availability.</li>
                            <li>Evolve the application as the product develops.</li>
                        </ul>
                        <p className="mt-3">
                            We will make reasonable efforts to notify users of significant changes where
                            possible.
                        </p>
                        <p className="mt-3">
                            We may update these Terms of Service from time to time. Continued use of the
                            service after updates constitutes acceptance of the revised Terms.
                        </p>
                    </section>

                    {/* ── 5. Termination ────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            5. Termination
                        </h2>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>
                                We reserve the right to suspend or terminate accounts that violate these
                                Terms of Service, without prior notice.
                            </li>
                            <li>
                                You may delete your account and all associated data at any time from the
                                Settings page. Deletion is confirmed by a link sent to your email, is
                                permanent and cannot be undone.
                            </li>
                        </ul>
                    </section>

                    {/* ── 6. Privacy ────────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            6. Privacy
                        </h2>
                        <p>
                            Your use of Movie Nest is also governed by our{" "}
                            <a
                                href="/privacy"
                                className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                            >
                                Privacy Policy
                            </a>
                            , which describes how we collect, use, and protect your personal data. By
                            using this service, you agree to the terms of the Privacy Policy.
                        </p>
                    </section>

                    {/* ── 7. Third-Party Services ───────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            7. Third-Party Services
                        </h2>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">Google Sign-In</strong> - Google
                                OAuth 2.0 is used as an optional authentication method. We request only
                                the standard <code className="text-xs bg-gray-100 dark:bg-zinc-800 px-1 py-0.5 rounded">openid</code>,{" "}
                                <code className="text-xs bg-gray-100 dark:bg-zinc-800 px-1 py-0.5 rounded">email</code>, and{" "}
                                <code className="text-xs bg-gray-100 dark:bg-zinc-800 px-1 py-0.5 rounded">profile</code> scopes.
                                We do not access your Google Drive, Contacts, Calendar, or any other
                                Google service. Your use of Google Sign-In is also subject to{" "}
                                <a
                                    href="https://policies.google.com/terms"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                                >
                                    Google&apos;s Terms of Service
                                </a>
                                .
                            </li>
                            <li>
                                <strong className="text-gray-900 dark:text-zinc-100">The Movie Database (TMDB)</strong> - movie
                                and series metadata is sourced from TMDB. Your personal data is not
                                shared with TMDB. TMDB content is subject to their own terms of use.
                            </li>
                        </ul>
                    </section>

                    {/* ── 8. Disclaimers ────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            8. Disclaimers
                        </h2>
                        <p className="mb-3">
                            Movie Nest is provided <strong className="text-gray-900 dark:text-zinc-100">&quot;as is&quot;</strong> without
                            warranties of any kind, express or implied. We do not warrant that:
                        </p>
                        <ul className="list-disc list-outside ml-5 space-y-2">
                            <li>The service will be uninterrupted, error-free, or available at all times.</li>
                            <li>Any specific feature will remain available indefinitely.</li>
                            <li>Third-party data sources such as TMDB will remain accurate or available.</li>
                        </ul>
                    </section>

                    {/* ── 9. Limitation of Liability ────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            9. Limitation of Liability
                        </h2>
                        <p>
                            To the fullest extent permitted by applicable law, Movie Nest and its
                            operators shall not be liable for any indirect, incidental, or consequential
                            damages arising from your use of the service. The service is provided without
                            guarantees of data permanence or uptime. You are responsible for maintaining
                            your own backups of any data you consider critical.
                        </p>
                    </section>

                    {/* ── 10. Contact ───────────────────────────────────────── */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            10. Contact
                        </h2>
                        <p>
                            If you have questions about these Terms of Service, please contact us at{" "}
                            <a
                                href="mailto:homemovienest@gmail.com"
                                className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                            >
                                homemovienest@gmail.com
                            </a>
                            .
                        </p>
                    </section>

                    {/* ── 11. Copyright ─────────────────────────────────────── */}
                    <section id="copyright">
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            11. Copyright
                        </h2>
                        <p>
                            The source code, design, and images made for Movie Nest are copyright
                            © 2024-2026 Dmytro Yasynskyi. All rights reserved. The source code is
                            public so that it can be read; it is not open source. The{" "}
                            <a
                                href="https://github.com/iasynskyidmytro-a11/movie-nest/blob/main/LICENSE"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                            >
                                LICENSE
                            </a>{" "}
                            file in its repository sets the terms.
                        </p>
                        <p className="mt-3">
                            Third-party code, fonts, and pictures belong to their owners and stay under
                            their own licenses. We claim no rights to them, and these Terms do not limit
                            the rights that those licenses give you.
                        </p>
                    </section>

                    {/* ── 12. Credits ───────────────────────────────────────── */}
                    {/* The notice is verbatim from TMDB's API Terms of Use §3, as in the footer. */}
                    <section>
                        <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">
                            12. Credits
                        </h2>
                        <a
                            href="https://www.themoviedb.org/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-block mb-3 bg-black dark:bg-transparent rounded px-2 py-1"
                        >
                            <Image src="/tmdb-logo.svg" alt="TMDB logo" width={90} height={12} className="h-auto" />
                        </a>
                        <p>
                            Movie and series data, posters and other pictures come from{" "}
                            <a
                                href="https://www.themoviedb.org/"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-indigo-600 dark:text-amber-400 underline underline-offset-2"
                            >
                                The Movie Database (TMDB)
                            </a>
                            . This product uses TMDB and the TMDB APIs but is not endorsed, certified,
                            or otherwise approved by TMDB.
                        </p>
                        <p className="mt-3">
                            Where-to-watch data is powered by JustWatch and comes through TMDB.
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
