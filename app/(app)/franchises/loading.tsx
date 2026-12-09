import { Container } from "@/components/ui/container";
import { LIST_PAGES, LIST_PANE } from "@/lib/list-styles";

// Loading state of /franchises while the page loads the franchises on the
// server: filter bar, list pane (search, ranking help, rows, pagination) and
// the details pane, empty because nothing is selected on arrival. Keep it in
// step with FranchisesDashboard, FranchisesFilterBar, FranchisesList and
// FranchisesDetailPane.
const BLOCK = "bg-gray-200 dark:bg-zinc-800";

export default function FranchisesLoading() {
  return (
    <Container className="flex-1 flex flex-col overflow-hidden px-4 sm:px-6 lg:px-8">
      <div className="flex flex-col pt-4 animate-pulse">
        {/* Filter bar */}
        <div className="flex items-center gap-3 mb-3">
          {[96, 92, 116, 118].map((w, i) => (
            <div key={i} className={`h-9 rounded-md ${BLOCK}`} style={{ width: w }} />
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[calc(36%-50px)_calc(64%+50px)] [@media(min-width:1024px)_and_(max-height:1080px)]:grid-cols-[calc(36%-80px)_calc(64%+80px)]">
          {/* List: the search and the ranking help in one row, rows, pagination */}
          <div className={LIST_PANE}>
            <div className="flex gap-2 mb-2">
              <div className="h-10 flex-1 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
              <div className="h-10 w-10 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
            </div>
            <div className="flex-1 min-h-0 flex flex-col gap-1 overflow-hidden">
              {[78, 60, 85, 52, 70, 90, 64, 74, 56, 82, 68, 88, 58, 76, 62, 84, 54, 72, 66, 80, 57, 75, 63, 81].map((w, i) => (
                <div key={i} className="flex justify-between items-center gap-2 py-[4.5px] pl-2.5 pr-5 rounded-md">
                  <div className="h-4 rounded bg-gray-200 dark:bg-gray-700/70" style={{ width: `${w}%` }} />
                  <div className="h-3 w-6 rounded bg-gray-200 dark:bg-gray-700/70 shrink-0" />
                </div>
              ))}
            </div>
            <div className={LIST_PAGES}>
              <div className="h-8 w-16 rounded-md bg-gray-200 dark:bg-gray-700/70" />
              <div className="h-8 w-28 rounded-md bg-gray-200 dark:bg-gray-700/70" />
              <div className="h-8 w-16 rounded-md bg-gray-200 dark:bg-gray-700/70" />
            </div>
          </div>

          {/* Details pane, empty until a franchise is picked */}
          <div className="flex items-center justify-center h-[calc(100vh-14rem)] bg-indigo-100/80 dark:bg-zinc-900/40 backdrop-blur-sm p-5 rounded-2xl border border-gray-200 dark:border-zinc-800/50">
            <div className={`h-4 w-52 rounded ${BLOCK}`} />
          </div>
        </div>
      </div>
    </Container>
  );
}
