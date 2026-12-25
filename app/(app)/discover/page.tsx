import { MovieSearch } from "@/components/movie-search";
import { Container } from "@/components/ui/container";
import { Search } from "lucide-react";
import { requireUserId } from "@/lib/auth/require-user";

// The `(app)` layout checks the session on a full page load only: on a
// navigation inside the app it is not rendered again, so the page asks
// itself (see lib/auth/require-user.ts).
export default async function DiscoverPage() {
    await requireUserId();
    return (
        <div className="flex flex-col h-full overflow-hidden">
            <Container className="px-4 sm:px-6 lg:px-8 pt-8 pb-6 [@media(max-height:1080px)]:pt-2 flex flex-col flex-1 min-h-0">
                <div className="flex items-center justify-center gap-2 mb-3 shrink-0">
                    <Search className="w-4 h-4 text-indigo-700 dark:text-amber-400 shrink-0" />
                    <p className="text-gray-800 dark:text-zinc-400 text-sm font-medium dark:font-normal text-center">
                        Search movies and series - add them to your Nest collection or Planned list
                    </p>
                </div>
                <MovieSearch />
            </Container>
        </div>
    );
}
