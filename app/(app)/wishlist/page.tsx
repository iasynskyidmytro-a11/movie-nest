import { DashboardWrapper } from "@/components/dashboard-wrapper";
import { VISIBLE_TITLE } from "@/lib/adult-content";
import { prisma } from "@/lib/prisma";
import { requireUserId } from "@/lib/auth/require-user";
import { formatUserMediaSlim, attachFranchiseReleasedCounts, userMediaSlimSelect } from "@/lib/format-user-media";

// Slim list shape — see lib/format-user-media.ts for rationale.

export default async function WishlistPage() {
  const userId = await requireUserId();

  const userMediaList = await prisma.userMedia.findMany({
    where:   { userId, inWishList: true, mediaItem: VISIBLE_TITLE },
    select:  userMediaSlimSelect,
    // `id` breaks ties of equal `createdAt` (rows inserted together), so
    // every refresh returns them in the same order.
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  // See /nest page for rationale — single batched MovieCollection
  // lookup that enriches each item's collectionJson with
  // `releasedPartsCount` for the franchise-filter dropdown.
  const media = await attachFranchiseReleasedCounts(
    userMediaList.map(formatUserMediaSlim),
  );

  return <DashboardWrapper media={media} mode="wishlist" />;
}
