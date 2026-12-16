import { DashboardSkeleton } from "@/components/dashboard-skeleton";
import { Container } from "@/components/ui/container";

export default function WishlistLoading() {
  return (
    // The same wrapper as DashboardWrapper, so the skeleton sits where
    // the page will.
    <div className="h-full">
      <Container className="h-full flex flex-col overflow-hidden px-4 sm:px-6 lg:px-8 pb-6">
        <DashboardSkeleton />
      </Container>
    </div>
  );
}
