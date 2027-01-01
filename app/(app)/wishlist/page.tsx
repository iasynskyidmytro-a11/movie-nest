import { DashboardWrapper } from "@/components/dashboard-wrapper";
import { requireUserId } from "@/lib/auth/require-user";
import { readLibraryList } from "@/lib/library-list";

// Slim list shape — see lib/format-user-media.ts for rationale.

export default async function WishlistPage() {
  const userId = await requireUserId();
  const media = await readLibraryList(userId, { inWishList: true });

  return <DashboardWrapper media={media} mode="wishlist" />;
}
