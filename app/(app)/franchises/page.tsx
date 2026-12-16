import { requireUserId } from "@/lib/auth/require-user";
import { Container } from "@/components/ui/container";
import { listFranchisesForSidebar } from "@/lib/franchises-service";
import { FranchisesDashboard } from "@/components/franchises/franchises-dashboard";

// Server-rendered shell, as on /nest: one fetch up front, then the
// FranchisesDashboard client wrapper paginates, filters and sorts in memory.
// No `limit` is passed, so the service returns all live MovieCollection rows
// in one query.
export default async function FranchisesPage() {
  const userId = await requireUserId();

  const { items } = await listFranchisesForSidebar(userId);

  return (
    <Container className="h-full flex flex-col overflow-hidden px-4 sm:px-6 lg:px-8 pb-6">
      <FranchisesDashboard rows={items} />
    </Container>
  );
}
