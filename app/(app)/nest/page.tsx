import { DashboardWrapper } from "@/components/dashboard-wrapper";
import { VISIBLE_TITLE } from "@/lib/adult-content";
import { prisma } from "@/lib/prisma";
import { requireUserId } from "@/lib/auth/require-user";
import { formatUserMediaSlim, attachFranchiseReleasedCounts, userMediaSlimSelect } from "@/lib/format-user-media";

// Slim list shape — see lib/format-user-media.ts for rationale. Detail-only
// fields (overview, poster, trailer, budget/revenue, people) are lazy-loaded
// by the right pane via GET /api/movies/[id] when a row is selected.

export default async function DashboardPage() {
  const userId = await requireUserId();

  const userMediaList = await prisma.userMedia.findMany({
    where:   { userId, inWishList: false, mediaItem: VISIBLE_TITLE },
    select:  userMediaSlimSelect,
    // `id` breaks ties of equal `createdAt` (rows inserted together), so
    // every refresh returns them in the same order.
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  // Adds `releasedPartsCount` to each collectionJson with one batched
  // MovieCollection lookup, so the franchise filter in dashboard.tsx applies
  // the same `>= 2 released parts` rule as /franchises.
  const media = await attachFranchiseReleasedCounts(
    userMediaList.map(formatUserMediaSlim),
  );

  return <DashboardWrapper media={media} mode="nest" />;
}
