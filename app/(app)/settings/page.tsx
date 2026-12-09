import { requireUserId, SESSION_EXPIRED_PATH } from "@/lib/auth/require-user";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { Container } from "@/components/ui/container";
import { Settings } from "lucide-react";
import { DeleteAccountForm } from "@/components/delete-account-form";
import { NicknameForm } from "@/components/nickname-form";
import { ActiveSessions } from "@/components/active-sessions";

export default async function SettingsPage() {
    const userId = await requireUserId();

    const user = await prisma.user.findUnique({
        where:  { id: userId },
        select: { email: true, name: true, nickname: true },
    });

    // Deleted between the session check and this read.
    if (!user) redirect(SESSION_EXPIRED_PATH);

    return (
        <div className="flex flex-col h-full overflow-y-auto">
            <Container className="px-4 sm:px-6 lg:px-8 [@media(min-width:1024px)_and_(max-height:1080px)]:px-[400px] pt-8 pb-10 max-w-[55rem]">

                <div className="flex items-center gap-3 mb-8">
                    <Settings className="w-7 h-7 text-indigo-700 dark:text-amber-400" />
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Settings</h1>
                </div>

                {/* ── Account ─────────────────────────────────────────────── */}
                <section className="mb-8">
                    <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-3">
                        Account
                    </h2>
                    <div className="rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 divide-y divide-gray-100 dark:divide-zinc-800">
                        <div>
                            <Row label="Email" value={user.email} />
                            {/* The address is the account: there is nothing
                                else to manage about signing in. */}
                            <p className="px-4 pb-3 -mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                                You sign in with a code sent to this address, or with Google.
                            </p>
                        </div>
                        {user.name && <Row label="Name" value={user.name} />}
                        <NicknameForm initialNickname={user.nickname ?? null} />
                    </div>
                </section>

                {/* ── Security ────────────────────────────────────────────── */}
                <section className="mb-8">
                    <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-3">
                        Security
                    </h2>
                    <ActiveSessions />
                </section>

                {/* ── Danger Zone ─────────────────────────────────────────── */}
                <section className="mb-8">
                    <h2 className="text-sm font-semibold uppercase tracking-wider text-red-500 dark:text-red-400 mb-3">
                        Danger Zone
                    </h2>
                    <div className="rounded-xl border border-red-200 dark:border-red-500/20 bg-white dark:bg-zinc-900 divide-y divide-red-100 dark:divide-red-500/10">
                        <div className="px-4 py-4 flex flex-col gap-3">
                            <div className="flex items-start justify-between gap-4">
                                <div>
                                    <p className="text-sm font-medium text-gray-800 dark:text-zinc-200">Delete Account</p>
                                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                                        Permanently delete your account and all associated data. This cannot be undone.
                                    </p>
                                </div>
                                <DeleteAccountForm />
                            </div>
                        </div>
                    </div>
                </section>

            </Container>
        </div>
    );
}

function Row({ label, value }: { label: string; value: string }) {
    return (
        <div className="px-4 py-3 flex items-center justify-between">
            <span className="text-sm font-medium text-gray-700 dark:text-zinc-300">{label}</span>
            <span className="text-sm text-gray-900 dark:text-white">{value}</span>
        </div>
    );
}
