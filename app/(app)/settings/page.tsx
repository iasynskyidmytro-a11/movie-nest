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
            <Container className="px-4 sm:px-6 lg:px-8 [@media(max-height:1080px)]:max-w-[1200px] pt-8 pb-10 max-w-[75rem]">

                <div className="rounded-2xl border border-white/90 dark:border-zinc-700 bg-white/70 dark:bg-zinc-900 p-4 sm:p-6 flex flex-col gap-8">
                    <div className="flex items-center gap-3">
                        <Settings className="w-7 h-7 text-indigo-700 dark:text-amber-400" />
                        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Settings</h1>
                    </div>

                    <section>
                        <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-900 dark:text-zinc-100 mb-3">
                            Account
                        </h2>
                        <div className="rounded-xl border border-indigo-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/60 divide-y divide-gray-200 dark:divide-zinc-700">
                            <div>
                                <Row label="Email" value={user.email} />
                                {/* The address is the account: there is nothing
                                    else to manage about signing in. */}
                                <p className="px-4 pb-3 -mt-1 text-xs text-zinc-700 dark:text-zinc-300">
                                    You sign in with a code sent to this address, or with Google.
                                </p>
                            </div>
                            {user.name && <Row label="Name" value={user.name} />}
                            <NicknameForm initialNickname={user.nickname ?? null} />
                        </div>
                    </section>

                    <section>
                        <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-900 dark:text-zinc-100 mb-3">
                            Security
                        </h2>
                        <ActiveSessions />
                    </section>

                    <section>
                        <h2 className="text-sm font-semibold uppercase tracking-wider text-red-700 dark:text-red-400 mb-3">
                            Danger Zone
                        </h2>
                        <div className="rounded-xl border border-red-300 dark:border-red-500/40 bg-white dark:bg-zinc-800/60">
                            <div className="px-4 py-4 flex flex-col gap-3">
                                <div className="flex items-start justify-between gap-4">
                                    <div>
                                        <p className="text-sm font-medium text-gray-800 dark:text-zinc-200">Delete Account</p>
                                        <p className="text-xs text-zinc-700 dark:text-zinc-300 mt-0.5">
                                            Permanently delete your account and all associated data. This cannot be undone.
                                        </p>
                                    </div>
                                    <DeleteAccountForm />
                                </div>
                            </div>
                        </div>
                    </section>
                </div>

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
