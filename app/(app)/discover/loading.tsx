import { Container } from "@/components/ui/container";
import { Search } from "lucide-react";

// Loading state of the Search page: the line above the search, the centred
// search row and the Trending panel with poster tiles in the columns and
// gaps of DiscoverTrending's grid. Keep it in step with
// app/(app)/discover/page.tsx, MovieSearch and DiscoverTrending.
const BLOCK = "bg-gray-200 dark:bg-zinc-800";

export default function DiscoverLoading() {
  return (
    <div className="flex flex-col h-full overflow-hidden">
      <Container className="px-4 sm:px-6 lg:px-8 pt-8 pb-6 [@media(max-height:1080px)]:pt-2 flex flex-col flex-1 min-h-0">
        <div className="flex items-center justify-center gap-2 mb-3 shrink-0">
          <Search className="w-4 h-4 text-indigo-700 dark:text-amber-400 shrink-0" />
          <p className="text-gray-800 dark:text-zinc-400 text-sm font-medium dark:font-normal text-center">
            Search movies and series - add them to your Nest collection or Planned list
          </p>
        </div>

        <div className="animate-pulse w-full flex flex-col flex-1 min-h-0">
          {/* Search row: query, year, Search; the view toggle at the right */}
          <div className="relative flex items-center justify-center gap-2 w-full shrink-0">
            <div className={`h-10 w-[25rem] rounded-md ${BLOCK}`} />
            <div className={`h-10 w-[9.375rem] rounded-md ${BLOCK}`} />
            <div className={`h-10 w-[8.125rem] rounded-md ${BLOCK}`} />
            <div className={`absolute right-0 top-1/2 -translate-y-1/2 h-9 w-[4.25rem] rounded-lg ${BLOCK}`} />
          </div>

          {/* The results panel: Trending header, then the poster grid */}
          <div className="mt-3 [@media(min-height:1081px)]:mt-5 flex-1 min-h-0 flex flex-col gap-3 overflow-hidden bg-white/70 dark:bg-zinc-900/40 backdrop-blur-md rounded-2xl border border-white/90 dark:border-zinc-800/50 p-3">
            <div className="flex items-center gap-2 px-1 shrink-0">
              <div className={`h-3 w-24 rounded ${BLOCK}`} />
              <div className={`h-3 w-32 rounded ${BLOCK}`} />
              <div className={`ml-auto h-6 w-20 rounded-md ${BLOCK}`} />
            </div>
            <div className="grid grid-cols-5 [@media(min-width:1800px)_and_(min-height:1081px)]:grid-cols-6 gap-3 [@media(min-height:1081px)]:gap-4 p-1 pr-3">
              {Array.from({ length: 18 }).map((_, i) => (
                <div key={i} className={`aspect-[2/3] rounded-xl ${BLOCK}`} />
              ))}
            </div>
          </div>
        </div>
      </Container>
    </div>
  );
}
