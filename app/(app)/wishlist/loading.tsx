import { DashboardSkeleton } from "@/components/dashboard-skeleton";
import { Container } from "@/components/ui/container";

export default function WishlistLoading() {
  return (
    // The same wrapper as DashboardWrapper, so the skeleton sits where
    // the page will.
    <div className="flex-1 h-full">
      <Container className="flex-1 flex flex-col overflow-hidden px-4 sm:px-6 lg:px-8">
        <DashboardSkeleton />
      </Container>
    </div>
  );
}
