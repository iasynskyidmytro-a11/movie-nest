import { ReactNode } from "react";
import type { Viewport } from "next";
import { AppShell } from "@/components/app-shell";
import { DeepDiveProvider } from "@/contexts/deep-dive-context";
import { DeepDiveModal } from "@/components/deep-dive/deep-dive-modal";
import { MediaStatusProvider } from "@/contexts/media-status-context";
import { requireUserId } from "@/lib/auth/require-user";

// A phone lays these pages out as wide as AppShell is at least and shows the
// whole width, scaled down; it can still be zoomed. `undefined` takes away the
// `initial-scale=1` that Next.js adds by itself: with it the phone would show a
// corner of the page in its full size.
export const viewport: Viewport = { width: 1280, initialScale: undefined };

export default async function AppGroupLayout({
  children,
}: {
  children: ReactNode;
}) {
  await requireUserId();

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
