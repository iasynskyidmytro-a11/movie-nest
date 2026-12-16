import { Container } from "@/components/ui/container";
import { ListRowsSkeleton } from "@/components/dashboard-skeleton";
import { LIST_COLUMNS, LIST_PANE } from "@/lib/list-styles";

// Loading state of /franchises while the page loads the franchises on the
// server: filter bar, list pane (search, ranking help, rows, pagination) and
// the details pane, empty because nothing is selected on arrival. Keep it in
// step with FranchisesDashboard, FranchisesFilterBar, FranchisesList and
// FranchisesDetailPane.
const BLOCK = "bg-gray-200 dark:bg-zinc-800";

export default function FranchisesLoading() {
  return (
    <Container className="h-full flex flex-col overflow-hidden px-4 sm:px-6 lg:px-8 pb-6">
      <div className="flex-1 min-h-0 flex flex-col pt-4 animate-pulse">
        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-3 mb-3">
          {[96, 92, 116, 118].map((w, i) => (
            <div key={i} className={`h-9 rounded-md ${BLOCK}`} style={{ width: w }} />
          ))}
        </div>

        <div className={LIST_COLUMNS}>
          {/* List: the search and the ranking help in one row, rows, pagination */}
          <div className={LIST_PANE}>
            <div className="flex gap-2 mb-2">
              <div className="h-10 flex-1 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
              <div className="h-10 w-10 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
            </div>
            <ListRowsSkeleton />
          </div>

          {/* Details pane, empty until a franchise is picked */}
          <div className="flex items-center justify-center h-full bg-indigo-100/80 dark:bg-zinc-900/40 backdrop-blur-sm p-5 rounded-2xl border border-gray-200 dark:border-zinc-800/50">
            <div className={`h-4 w-52 rounded ${BLOCK}`} />
          </div>
        </div>
      </div>
    </Container>
  );
}
