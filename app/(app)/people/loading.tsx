import { Container } from "@/components/ui/container";

// Loading state of /people: the list pane (search, Top 20 Directors / Actors
// switch, rows) and the person panel (name, tabs, then the Information tab's
// three columns: photo and facts, biography, Known For posters). Keep it in
// step with PeopleExplorer and its InformationTab.
const BLOCK = "bg-gray-200 dark:bg-zinc-800";

export default function PeopleLoading() {
  return (
    <div className="flex flex-col h-full overflow-hidden">
      <Container className="px-4 sm:px-6 lg:px-8 pt-4 pb-6 flex flex-col flex-1 min-h-0">
        <div className="animate-pulse grid grid-cols-1 md:grid-cols-[20rem_1fr] gap-6 flex-1 min-h-0">
          {/* Left: search, the role switch, the list */}
          <aside className="flex flex-col min-h-0 rounded-xl border border-gray-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-sm p-4">
            <div className={`h-10 w-full rounded-md ${BLOCK}`} />
            <div className="mt-3 flex gap-1 rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-gray-100/60 dark:bg-zinc-800/40">
              <div className={`h-7 flex-1 rounded-md ${BLOCK}`} />
              <div className={`h-7 flex-1 rounded-md ${BLOCK}`} />
            </div>
            <div className="mt-4 flex-1 min-h-0 overflow-hidden flex flex-col gap-1">
              {[90, 70, 80, 60, 85, 65, 75, 55, 82, 68].map((w, i) => (
                <div key={i} className="flex items-center gap-3 p-2 rounded-lg">
                  <div className={`w-12 h-12 rounded-full shrink-0 ${BLOCK}`} />
                  <div className="flex flex-col gap-1.5 flex-1 min-w-0">
                    <div className={`h-4 rounded ${BLOCK}`} style={{ width: `${w}%` }} />
                    <div className={`h-3 w-1/3 rounded ${BLOCK}`} />
                  </div>
                </div>
              ))}
            </div>
          </aside>

          {/* Right: the person panel */}
          <section className="flex flex-col min-h-0 rounded-xl border border-gray-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-sm overflow-hidden">
            <div className="shrink-0 px-6 pt-6">
              <div className={`h-8 w-64 max-w-full rounded-lg ${BLOCK}`} />
              <div className="mt-5 flex gap-1 border-b border-gray-200 dark:border-zinc-800">
                <div className="px-4 py-2"><div className={`h-5 w-24 rounded ${BLOCK}`} /></div>
                <div className="px-4 py-2"><div className={`h-5 w-24 rounded ${BLOCK}`} /></div>
              </div>
            </div>

            {/* The Information tab: the same grid as InformationTab */}
            <div className="flex-1 min-h-0 overflow-hidden px-6 pt-5 pb-6">
              <div className="grid grid-cols-1 gap-x-10 gap-y-6 text-sm [@media(max-height:1080px)]:text-base min-[1200px]:grid-cols-[15rem_minmax(0,60ch)] min-[1650px]:grid-cols-[17.5rem_minmax(0,1fr)_auto]">
                <div className="flex flex-col sm:flex-row min-[1200px]:flex-col gap-5 min-[1200px]:row-span-2 min-[1650px]:row-span-1">
                  <div className={`w-full max-w-[16rem] sm:w-44 sm:shrink-0 min-[1200px]:w-full min-[1200px]:max-w-none aspect-[2/3] rounded-xl ${BLOCK}`} />
                  <div className="flex flex-col gap-3">
                    {[20, 28, 16, 24, 36].map((w, i) => (
                      <div key={i} className="flex flex-col gap-1.5">
                        <div className={`h-3 w-20 rounded ${BLOCK}`} />
                        <div className={`h-4 rounded ${BLOCK}`} style={{ width: `${w * 0.25}rem` }} />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="min-w-0 flex flex-col gap-3">
                  <div className={`h-4 w-24 rounded ${BLOCK}`} />
                  {[100, 97, 94, 99, 60, 100, 95, 98, 92, 70].map((w, i) => (
                    <div key={i} className={`h-4 rounded ${BLOCK}`} style={{ width: `${w}%` }} />
                  ))}
                </div>

                <div className="min-w-0 min-[1200px]:col-start-2 min-[1650px]:col-start-3 min-[1650px]:row-start-1">
                  <div className={`h-4 w-24 rounded mb-3 ${BLOCK}`} />
                  <div className="grid grid-cols-[repeat(3,7rem)] gap-3">
                    {Array.from({ length: 12 }).map((_, i) => (
                      <div key={i} className={`aspect-[2/3] rounded-lg ${BLOCK}`} />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </Container>
    </div>
  );
}
