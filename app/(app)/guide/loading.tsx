import { Container } from "@/components/ui/container";
import { BookOpen } from "lucide-react";

export default function GuideLoading() {
  return (
    <div className="flex flex-col h-full overflow-hidden">
      <Container className="px-4 sm:px-6 lg:px-8 pt-4 pb-10 flex flex-col flex-1 min-h-0">
        <div className="flex flex-col items-center mb-8 shrink-0">
          <div className="flex items-center gap-3 mb-2">
            <BookOpen className="w-8 h-8 text-indigo-700 dark:text-amber-400" />
            <h1 className="text-3xl font-bold text-gray-900 dark:text-white">How it works</h1>
          </div>
          <p className="text-gray-500 dark:text-zinc-400 text-sm text-center max-w-lg">
            Click a question to expand the answer
          </p>
        </div>

        <div className="animate-pulse flex-1 overflow-hidden min-h-0 space-y-3 pr-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="bg-white dark:bg-[#1A1A1A] border border-gray-200 dark:border-white/10 rounded-2xl p-5 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 flex-1 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-gray-200 dark:bg-zinc-800 shrink-0" />
                <div className="flex flex-col gap-1.5 flex-1 min-w-0">
                  <div className="h-3 w-16 rounded bg-gray-200 dark:bg-zinc-800" />
                  <div
                    className="h-4 rounded bg-gray-200 dark:bg-zinc-800"
                    style={{ width: `${[60, 75, 55, 70, 65, 80, 50, 72][i]}%` }}
                  />
                </div>
              </div>
              <div className="w-4 h-4 rounded bg-gray-200 dark:bg-zinc-800 shrink-0" />
            </div>
          ))}
        </div>
      </Container>
    </div>
  );
}
