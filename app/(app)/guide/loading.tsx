import { Container } from "@/components/ui/container";

export default function GuideLoading() {
    return (
        <div className="h-full overflow-hidden">
            <div className="h-12 box-content border-b border-indigo-200/90 bg-[#dbe4ff]/86 dark:border-zinc-700/55 dark:bg-[#121212]/86" />
            <Container className="px-4 sm:px-6 lg:px-8">
                <div className="mt-5 h-screen animate-pulse rounded-2xl border border-white bg-[#f1f5ff] px-4 pt-8 sm:px-9 sm:pt-9 dark:border-zinc-700/60 dark:bg-[#161618]">
                    <div className="h-8 w-56 max-w-full rounded bg-gray-200 dark:bg-zinc-800" />
                    <div className="mt-4 h-4 w-[34rem] max-w-full rounded bg-gray-200 dark:bg-zinc-800" />
                    <div className="mt-8 grid gap-6 md:grid-cols-3">
                        {[0, 1, 2].map((i) => <div key={i} className="h-80 rounded-2xl bg-gray-200/70 dark:bg-zinc-800/60" />)}
                    </div>
                </div>
            </Container>
        </div>
    );
}
