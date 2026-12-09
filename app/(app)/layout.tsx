import { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { DeepDiveProvider } from "@/contexts/deep-dive-context";
import { DeepDiveModal } from "@/components/deep-dive/deep-dive-modal";
import { MediaStatusProvider } from "@/contexts/media-status-context";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { SESSION_EXPIRED_PATH } from "@/lib/auth/require-user";
import { redirect } from "next/navigation";

export default async function AppGroupLayout({
  children,
}: {
  children: ReactNode;
}) {
  const session = await getServerSession(authOptions);

  // The middleware has already sent visitors WITHOUT a session cookie to
  // /login, so getting here with no session means the cookie is present
  // but no longer accepted (the account was deleted). Such a
  // cookie must be deleted first — going straight to /login would loop,
  // see `lib/auth/require-user.ts`.
  if (!session?.user?.id) {
    redirect(SESSION_EXPIRED_PATH);
  }

  // Order matters: MediaStatusProvider must wrap DeepDiveProvider, which
  // subscribes to the media-status store at mount (useMediaStatusStore would
  // throw otherwise). See docs/architecture/media-status-architecture.md.
  //
  // DeepDiveProvider sits outside AppShell so header, footer and nav code can
  // call useDeepDive too; it is scoped to (app) so public pages skip it.
  // DeepDiveModal is a sibling of AppShell, not a child: the modal belongs to
  // the provider, and AppShell's overflow:hidden and backdrop-blur stacking
  // context cannot trap the Dialog's Radix portal.
  return (
    <MediaStatusProvider>
      <DeepDiveProvider>
        <DeepDiveModal />
        <AppShell>{children}</AppShell>
      </DeepDiveProvider>
    </MediaStatusProvider>
  );
}
