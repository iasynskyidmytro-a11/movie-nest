import { DashboardWrapper } from "@/components/dashboard-wrapper";
import { requireUserId } from "@/lib/auth/require-user";
import { readLibraryList } from "@/lib/library-list";

// Slim list shape — see lib/format-user-media.ts for rationale. Detail-only
// fields (overview, poster, trailer, budget/revenue, people) are lazy-loaded
// by the right pane via GET /api/movies/[id] when a row is selected.

export default async function DashboardPage() {
  const userId = await requireUserId();
  const media = await readLibraryList(userId, { inWishList: false });

  return <DashboardWrapper media={media} mode="nest" />;
}
