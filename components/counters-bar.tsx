'use client';

import { useEffect, useMemo, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { Container } from "@/components/ui/container";
import { MovieFromSearch, FilterType, RecentWindow } from "@/types/movie";
import { matchesSearch } from "@/lib/search-normalization";
import { Button } from "@/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
} from "@/components/ui/command";
import {
    Shuffle,
    Film,
    Tv,
    ListChecks,
    Library,
    Layers,
    HelpCircle,
    ListCollapse,
    ChevronsUpDown,
    Check,
    Clock,
    UserRound,
    X,
} from "lucide-react";
import { motion, useAnimation } from "framer-motion";
import { toast } from "@/hooks/use-toast";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";

interface CountersBarProps {
    media: MovieFromSearch[];
    filteredMedia: MovieFromSearch[];
    // Called as a pick begins; what it returns opens the picked title, unless
    // the user has done something else by then.
    onPick: () => (id: string) => void;
    selectedFilter: FilterType;
    onFilterChange: (filter: FilterType) => void;
    recentWindow: RecentWindow;
    onRecentWindowChange: (window: RecentWindow) => void;
    availablePersons: string[];
    directorFilter: string | null;
    onDirectorFilterChange: (person: string | null) => void;
    availableStars: string[];
    starsFilter: string | null;
    onStarsFilterChange: (star: string | null) => void;
    availableGenres: string[];
    genreFilter: string | null;
    onGenreFilterChange: (genre: string | null) => void;
    availableYears: number[];
    yearFilter: number | null;
    onYearFilterChange: (year: number | null) => void;
    availableFranchises: { id: number; name: string }[];
    franchiseFilter: number | null;
    onFranchiseFilterChange: (id: number | null) => void;
    onResetAllFilters: () => void;
    onUpdate?: (id: string, changes: Partial<MovieFromSearch>) => void;
}

export function CountersBar({ media, filteredMedia, onPick, selectedFilter, onFilterChange, recentWindow, onRecentWindowChange, availablePersons, directorFilter, onDirectorFilterChange, availableStars, starsFilter, onStarsFilterChange, availableGenres, genreFilter, onGenreFilterChange, availableYears, yearFilter, onYearFilterChange, availableFranchises, franchiseFilter, onFranchiseFilterChange, onResetAllFilters, onUpdate }: CountersBarProps) {
    const router = useRouter();
    const buttonControls = useAnimation();
    const [isSelecting, setIsSelecting] = useState(false);
    const [personOpen, setPersonOpen] = useState(false);
    const [personSearch, setPersonSearch] = useState("");
    const [directorTooltipOpen, setDirectorTooltipOpen] = useState(false);
    const directorTextRef = useRef<HTMLSpanElement>(null);
    const directorTooltipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [starsOpen, setStarsOpen] = useState(false);
    const [starsSearch, setStarsSearch] = useState("");
    const [starsTooltipOpen, setStarsTooltipOpen] = useState(false);
    const starsTextRef = useRef<HTMLSpanElement>(null);
    const starsTooltipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [genreOpen, setGenreOpen] = useState(false);
    const [genreSearch, setGenreSearch] = useState("");
    const [yearOpen, setYearOpen] = useState(false);
    const [yearSearch, setYearSearch] = useState("");
    const [franchiseOpen, setFranchiseOpen] = useState(false);
    const [franchiseSearch, setFranchiseSearch] = useState("");
    const [pickerMode, setPickerMode] = useState<'watchlist' | 'filtered'>('watchlist');
    const shuffleBag = useRef<string[]>([]);
    const prevPoolKey = useRef<string>('');
    const isMountedRef = useRef(false);
    useEffect(() => {
        isMountedRef.current = true;
        return () => { isMountedRef.current = false; };
    }, []);

    // Director and Stars lists can hold thousands of names, too slow to render
    // in a popover. A list cross-filters narrowed to ≤ LIST_CAP names renders
    // on open; otherwise empty input shows a "type to search" hint and typed
    // input filters, capped at LIST_CAP. Null = show the hint.
    const LIST_CAP = 200;
    const personMatches = useMemo<string[] | null>(() => {
        const q = personSearch.trim();
        if (q.length === 0) {
            return availablePersons.length <= LIST_CAP ? availablePersons : null;
        }
        const out: string[] = [];
        for (const p of availablePersons) {
            if (matchesSearch(p, q)) {
                out.push(p);
                if (out.length >= LIST_CAP) break;
            }
        }
        return out;
    }, [availablePersons, personSearch]);

    const starsMatches = useMemo<string[] | null>(() => {
        const q = starsSearch.trim();
        if (q.length === 0) {
            return availableStars.length <= LIST_CAP ? availableStars : null;
        }
        const out: string[] = [];
        for (const s of availableStars) {
            if (matchesSearch(s, q)) {
                out.push(s);
                if (out.length >= LIST_CAP) break;
            }
        }
        return out;
    }, [availableStars, starsSearch]);

    // Same render-or-search idiom as director / stars: big libraries can carry
    // hundreds of franchises, and LIST_CAP guards the popover.
    const franchiseMatches = useMemo<{ id: number; name: string }[] | null>(() => {
        const q = franchiseSearch.trim();
        if (q.length === 0) {
            return availableFranchises.length <= LIST_CAP ? availableFranchises : null;
        }
        const out: { id: number; name: string }[] = [];
        for (const f of availableFranchises) {
            if (matchesSearch(f.name, q)) {
                out.push(f);
                if (out.length >= LIST_CAP) break;
            }
        }
        return out;
    }, [availableFranchises, franchiseSearch]);

    // id → name from the available list. Null (the "Franchise" placeholder)
    // in the brief window between a filter change and the auto-clear effect
    // in dashboard.tsx.
    const franchiseLabel = franchiseFilter == null
        ? null
        : availableFranchises.find((f) => f.id === franchiseFilter)?.name ?? null;

    function resolveType(item: MovieFromSearch): string | null {
        if (item.mediaType === 'tv') return 'series';
        if (item.mediaType === 'movie') return 'movie';
        return item.type ?? null;
    }

    const allCount = media.length;
    const movieCount = media.filter((item) => resolveType(item) === "movie").length;
    const seriesCount = media.filter((item) => resolveType(item) === "series").length;
    const watchlistCount = media.filter((item) => item.inWatchList).length;
    const watchedCount = media.filter((item) => !item.inWatchList).length;

    const recentWindowMs: Record<RecentWindow, number> = {
        '24h': 86_400_000,
        '7d':  604_800_000,
        '30d': 2_592_000_000,
    };
    const now = Date.now();
    // Recency reads `bucketEnteredAt` (set on insert and on every real
    // `inWishList` flip), falling back to `createdAt` for rows older than the
    // column, so a title moved Wishlist→Nest today lands in `Recent 24h`.
    const countRecent = (window: RecentWindow) => {
        const cutoff = now - recentWindowMs[window];
        return media.filter((item) => {
            const ts = item.bucketEnteredAt || item.createdAt;
            if (!ts) return false;
            return new Date(ts).getTime() >= cutoff;
        }).length;
    };

    // Random Pick pool, scoped to the current filter + search view: `watchlist`
    // picks from items still in the watchlist (and removes the pick from it);
    // `filtered` picks from the whole filtered list (read-only).
    const filteredWatchlistPool = filteredMedia.filter(item => item.inWatchList);
    const pickerPool = pickerMode === 'watchlist' ? filteredWatchlistPool : filteredMedia;

    const handleRandomMovie = async () => {
        setIsSelecting(true);

        if (pickerPool.length === 0) {
            toast({
                variant: 'destructive',
                title: 'Nothing to pick',
                description: pickerMode === 'watchlist'
                    ? 'No watchlist items match the current filters.'
                    : 'The filtered list is empty.',
            });
            setIsSelecting(false);
            return;
        }

        // Pre-shuffled bag avoids repeating the same pick until every item
        // in the pool has been picked once. The pool key invalidates the
        // bag when the source pool changes (filter/search/membership).
        const poolIds = pickerPool.map(m => m.id);
        const poolKey = poolIds.join(',');
        if (poolKey !== prevPoolKey.current) {
            prevPoolKey.current = poolKey;
            shuffleBag.current = [];
        }
        const validBag = shuffleBag.current.filter(id => poolIds.includes(id));
        if (validBag.length === 0) {
            shuffleBag.current = [...poolIds].sort(() => Math.random() - 0.5);
        }
        const pickedId = shuffleBag.current.shift()!;
        const picked = pickerPool.find(m => m.id === pickedId)!;
        const openPicked = onPick();

        if (pickerMode === 'watchlist') {
            onUpdate?.(picked.id, { inWatchList: false });
            try {
                // `fetch` throws only on transport failures; HTTP errors
                // resolve, so without the `res.ok` check the optimistic
                // `inWatchList: false` would stick after a rejected PATCH.
                const res = await fetch(`/api/movies/${picked.id}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ inWatchList: false }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                // Only after a SUCCESSFUL persist: a client PATCH does not
                // invalidate the cached /nest + /wishlist RSC snapshot, so a
                // later browser Back would restore inWatchList=true.
                // router.refresh() updates the cached entry in place.
                router.refresh();
            } catch (error) {
                console.error("Failed to remove from watchlist:", error);
                onUpdate?.(picked.id, { inWatchList: true });
                toast({
                    variant: 'destructive',
                    title: 'Could not update watchlist',
                    description: 'The picked title is still in your watchlist. Please try again.',
                });
                // Skip the success path (animation, openPicked): with the
                // error toast it would read as success and failure at once.
                // The trailing setIsSelecting never runs after this return,
                // so reset it here.
                setIsSelecting(false);
                return;
            }
        }

        // The user has left the page: the mark is saved, there is nothing to
        // animate or to open.
        if (!isMountedRef.current) return;

        await buttonControls.start({
            scale: [1, 0.9, 1.1, 1],
            rotate: [0, -10, 10, -10, 0],
            transition: { duration: 0.8, ease: [0.4, 0, 0.2, 1] },
        });

        await new Promise(r => setTimeout(r, 100));
        openPicked(picked.id);
        setIsSelecting(false);
    };

    const filterOptions: { value: string; type: FilterType; count: number; Icon: typeof Film; label: string; strikethrough?: boolean; window?: RecentWindow }[] = [
        { value: "all",        type: "all",       count: allCount,           Icon: Library,      label: "All" },
        { value: "movies",     type: "movies",    count: movieCount,         Icon: Film,         label: "Movies" },
        { value: "series",     type: "series",    count: seriesCount,        Icon: Tv,           label: "Series" },
        { value: "watchlist",  type: "watchlist", count: watchlistCount,     Icon: ListChecks,   label: "Watchlist" },
        { value: "watched",    type: "watched",   count: watchedCount,       Icon: ListCollapse, label: "Watchlist", strikethrough: true },
        { value: "recent:24h", type: "recent",    count: countRecent('24h'), Icon: Clock,        label: "Recent 24h", window: '24h' },
        { value: "recent:7d",  type: "recent",    count: countRecent('7d'),  Icon: Clock,        label: "Recent 7d",  window: '7d' },
        { value: "recent:30d", type: "recent",    count: countRecent('30d'), Icon: Clock,        label: "Recent 30d", window: '30d' },
    ];

    const currentValue = selectedFilter === 'recent' ? `recent:${recentWindow}` : selectedFilter;
    const currentOption = filterOptions.find(o => o.value === currentValue)!;

    const handleFilterValueChange = (v: string) => {
        const opt = filterOptions.find(o => o.value === v);
        if (!opt) return;
        if (opt.type === 'recent' && opt.window) {
            onRecentWindowChange(opt.window);
        } else {
            onFilterChange(opt.type);
        }
    };

    return (
        <>
            <div className="w-full">
                <Container className="pt-3 pb-3">
                    {/* Filters (left, fluid) + Random Pick (right, fixed),
                        split by a divider; on narrow screens flex-wrap drops
                        Random Pick to its own line. */}
                    <div className="flex items-center gap-3 flex-wrap">
                        <div className="flex items-center gap-2 flex-1 flex-wrap min-w-0">
                        <Select value={currentValue} onValueChange={handleFilterValueChange}>
                            <SelectTrigger className="w-44 bg-white dark:bg-zinc-800 border-gray-300 dark:border-zinc-700 text-indigo-700 dark:text-amber-400 hover:border-indigo-400/50 dark:hover:border-amber-400/50 focus:ring-indigo-400/30 dark:focus:ring-amber-400/30 focus:ring-offset-0 overflow-hidden">
                                <SelectValue>
                                    <span className="flex items-center gap-2 min-w-0">
                                        <currentOption.Icon className="w-4 h-4 shrink-0 text-indigo-700 dark:text-amber-400" />
                                        <span className="truncate">
                                            {currentOption.strikethrough
                                                ? <del>{currentOption.label}</del>
                                                : currentOption.label}
                                        </span>
                                        <span className="font-bold text-indigo-700 dark:text-amber-400 shrink-0">{currentOption.count}</span>
                                    </span>
                                </SelectValue>
                            </SelectTrigger>
                            <SelectContent className="bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700 text-gray-700 dark:text-zinc-300">
                                {filterOptions.map(({ value, count, Icon, label, strikethrough }) => (
                                    <SelectItem
                                        key={value}
                                        value={value}
                                        className="focus:bg-gray-100 dark:focus:bg-zinc-700 focus:text-indigo-700 dark:focus:text-amber-400 cursor-pointer data-[state=checked]:text-indigo-700 dark:data-[state=checked]:text-amber-400"
                                    >
                                        <span className="flex items-center gap-2">
                                            <Icon className="w-4 h-4 text-indigo-600 dark:text-amber-400/70" />
                                            <span>{strikethrough ? <del>{label}</del> : label}</span>
                                            <span className="ml-auto font-bold text-indigo-600 dark:text-amber-400/80">{count}</span>
                                        </span>
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>

                        <Popover open={personOpen} onOpenChange={(open) => { setPersonOpen(open); if (!open) setPersonSearch(""); }}>
                            <TooltipProvider>
                            <Tooltip open={directorTooltipOpen}>
                                <TooltipTrigger asChild>
                                    <PopoverTrigger asChild>
                                        <Button
                                            variant="outline"
                                            role="combobox"
                                            aria-expanded={personOpen}
                                            onMouseEnter={() => {
                                                const el = directorTextRef.current;
                                                if (el && el.scrollWidth > el.clientWidth) {
                                                    directorTooltipTimer.current = setTimeout(() => setDirectorTooltipOpen(true), 1000);
                                                }
                                            }}
                                            onMouseLeave={() => {
                                                if (directorTooltipTimer.current) clearTimeout(directorTooltipTimer.current);
                                                setDirectorTooltipOpen(false);
                                            }}
                                            className={`w-44 justify-between bg-white dark:bg-zinc-800 border-gray-300 dark:border-zinc-700 hover:bg-white dark:hover:bg-zinc-800 hover:border-indigo-400/50 dark:hover:border-amber-400/50 overflow-hidden ${
                                                directorFilter
                                                    ? 'text-indigo-700 dark:text-amber-400 border-indigo-500 dark:border-amber-400 hover:text-indigo-800 dark:hover:text-amber-300'
                                                    : 'text-gray-500 dark:text-zinc-400 hover:text-gray-600 dark:hover:text-zinc-300'
                                            }`}
                                        >
                                            <span className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                                                <UserRound className={`w-4 h-4 shrink-0 ${directorFilter ? 'text-indigo-700 dark:text-amber-400' : 'text-indigo-400 dark:text-amber-400/50'}`} />
                                                <span ref={directorTextRef} className="truncate text-sm">
                                                    {directorFilter ?? "Director / Writer"}
                                                </span>
                                            </span>
                                            {directorFilter ? (
                                                <X
                                                    className="w-3.5 h-3.5 shrink-0 ml-1 text-zinc-400 hover:text-gray-900 dark:hover:text-white"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onDirectorFilterChange(null);
                                                    }}
                                                />
                                            ) : (
                                                <ChevronsUpDown className="w-4 h-4 shrink-0 ml-1 opacity-50" />
                                            )}
                                        </Button>
                                    </PopoverTrigger>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                    {directorFilter ?? "Director / Writer"}
                                </TooltipContent>
                            </Tooltip>
                            </TooltipProvider>
                            <PopoverContent
                                align="start"
                                className="w-64 p-0 bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700"
                            >
                                <Command className="bg-white dark:bg-zinc-900" shouldFilter={false}>
                                    <div className="relative">
                                        <CommandInput
                                            placeholder="Search..."
                                            value={personSearch}
                                            onValueChange={setPersonSearch}
                                            className="pr-8 text-gray-800 dark:text-zinc-300 placeholder:text-gray-400 dark:placeholder:text-zinc-500 border-gray-200 dark:border-zinc-700"
                                        />
                                        {personSearch && (
                                            <button
                                                onClick={() => setPersonSearch("")}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <CommandList>
                                        {personMatches === null ? (
                                            <div className="text-gray-400 dark:text-zinc-500 py-6 text-sm text-center px-4">
                                                <span className="inline-flex items-center gap-1.5">
                                                    <span>Type to search director or writer…</span>
                                                    <TooltipProvider delayDuration={200}>
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <button
                                                                    type="button"
                                                                    tabIndex={-1}
                                                                    aria-label="How this filter works"
                                                                    className="text-gray-400 dark:text-zinc-500 hover:text-indigo-700 dark:hover:text-amber-400 transition-colors"
                                                                >
                                                                    <HelpCircle className="w-3.5 h-3.5" />
                                                                </button>
                                                            </TooltipTrigger>
                                                            <TooltipContent side="top" className="max-w-xs leading-relaxed text-left">
                                                                Long list - type to filter (e.g. &quot;Eastwood&quot; finds Clint Eastwood). Accents are ignored, so &quot;Penelope&quot; finds &quot;Penélope&quot;.
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    </TooltipProvider>
                                                </span>
                                            </div>
                                        ) : personMatches.length === 0 ? (
                                            <div className="text-gray-400 dark:text-zinc-500 py-4 text-sm text-center">
                                                No results found.
                                            </div>
                                        ) : (
                                            <CommandGroup>
                                                {personMatches.map((person) => (
                                                    <CommandItem
                                                        key={person}
                                                        value={person}
                                                        onSelect={() => {
                                                            onDirectorFilterChange(
                                                                directorFilter === person ? null : person
                                                            );
                                                            setPersonOpen(false);
                                                        }}
                                                        className="text-gray-700 dark:text-zinc-300 data-[selected=true]:bg-gray-100 dark:data-[selected=true]:bg-zinc-700 data-[selected=true]:text-indigo-700 dark:data-[selected=true]:text-amber-400 cursor-pointer"
                                                    >
                                                        <Check
                                                            className={`mr-2 h-4 w-4 shrink-0 ${
                                                                directorFilter === person
                                                                    ? "text-indigo-700 dark:text-amber-400 opacity-100"
                                                                    : "opacity-0"
                                                            }`}
                                                        />
                                                        <span className="truncate">{person}</span>
                                                    </CommandItem>
                                                ))}
                                            </CommandGroup>
                                        )}
                                    </CommandList>
                                </Command>
                            </PopoverContent>
                        </Popover>

                        <Popover open={starsOpen} onOpenChange={(open) => { setStarsOpen(open); if (!open) setStarsSearch(""); }}>
                            <TooltipProvider>
                            <Tooltip open={starsTooltipOpen}>
                                <TooltipTrigger asChild>
                                    <PopoverTrigger asChild>
                                        <Button
                                            variant="outline"
                                            role="combobox"
                                            aria-expanded={starsOpen}
                                            onMouseEnter={() => {
                                                const el = starsTextRef.current;
                                                if (el && el.scrollWidth > el.clientWidth) {
                                                    starsTooltipTimer.current = setTimeout(() => setStarsTooltipOpen(true), 1000);
                                                }
                                            }}
                                            onMouseLeave={() => {
                                                if (starsTooltipTimer.current) clearTimeout(starsTooltipTimer.current);
                                                setStarsTooltipOpen(false);
                                            }}
                                            className={`w-44 justify-between bg-white dark:bg-zinc-800 border-gray-300 dark:border-zinc-700 hover:bg-white dark:hover:bg-zinc-800 hover:border-indigo-400/50 dark:hover:border-amber-400/50 overflow-hidden ${
                                                starsFilter
                                                    ? 'text-indigo-700 dark:text-amber-400 border-indigo-500 dark:border-amber-400 hover:text-indigo-800 dark:hover:text-amber-300'
                                                    : 'text-gray-500 dark:text-zinc-400 hover:text-gray-600 dark:hover:text-zinc-300'
                                            }`}
                                        >
                                            <span className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                                                <Film className={`w-4 h-4 shrink-0 ${starsFilter ? 'text-indigo-700 dark:text-amber-400' : 'text-indigo-400 dark:text-amber-400/50'}`} />
                                                <span ref={starsTextRef} className="truncate text-sm">
                                                    {starsFilter ?? "Stars"}
                                                </span>
                                            </span>
                                            {starsFilter ? (
                                                <X
                                                    className="w-3.5 h-3.5 shrink-0 ml-1 text-zinc-400 hover:text-gray-900 dark:hover:text-white"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onStarsFilterChange(null);
                                                    }}
                                                />
                                            ) : (
                                                <ChevronsUpDown className="w-4 h-4 shrink-0 ml-1 opacity-50" />
                                            )}
                                        </Button>
                                    </PopoverTrigger>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                    {starsFilter ?? "Stars"}
                                </TooltipContent>
                            </Tooltip>
                            </TooltipProvider>
                            <PopoverContent
                                align="start"
                                className="w-64 p-0 bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700"
                            >
                                <Command className="bg-white dark:bg-zinc-900" shouldFilter={false}>
                                    <div className="relative">
                                        <CommandInput
                                            placeholder="Search..."
                                            value={starsSearch}
                                            onValueChange={setStarsSearch}
                                            className="pr-8 text-gray-800 dark:text-zinc-300 placeholder:text-gray-400 dark:placeholder:text-zinc-500 border-gray-200 dark:border-zinc-700"
                                        />
                                        {starsSearch && (
                                            <button
                                                onClick={() => setStarsSearch("")}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <CommandList>
                                        {starsMatches === null ? (
                                            <div className="text-gray-400 dark:text-zinc-500 py-6 text-sm text-center px-4">
                                                <span className="inline-flex items-center gap-1.5">
                                                    <span>Type to search a star…</span>
                                                    <TooltipProvider delayDuration={200}>
                                                        <Tooltip>
                                                            <TooltipTrigger asChild>
                                                                <button
                                                                    type="button"
                                                                    tabIndex={-1}
                                                                    aria-label="How this filter works"
                                                                    className="text-gray-400 dark:text-zinc-500 hover:text-indigo-700 dark:hover:text-amber-400 transition-colors"
                                                                >
                                                                    <HelpCircle className="w-3.5 h-3.5" />
                                                                </button>
                                                            </TooltipTrigger>
                                                            <TooltipContent side="top" className="max-w-xs leading-relaxed text-left">
                                                                Long list - type to filter (e.g. &quot;Eastwood&quot; finds Clint Eastwood). Accents are ignored, so &quot;Penelope&quot; finds &quot;Penélope&quot;.
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    </TooltipProvider>
                                                </span>
                                            </div>
                                        ) : starsMatches.length === 0 ? (
                                            <div className="text-gray-400 dark:text-zinc-500 py-4 text-sm text-center">
                                                No results found.
                                            </div>
                                        ) : (
                                            <CommandGroup>
                                                {starsMatches.map((star) => (
                                                    <CommandItem
                                                        key={star}
                                                        value={star}
                                                        onSelect={() => {
                                                            onStarsFilterChange(
                                                                starsFilter === star ? null : star
                                                            );
                                                            setStarsOpen(false);
                                                        }}
                                                        className="text-gray-700 dark:text-zinc-300 data-[selected=true]:bg-gray-100 dark:data-[selected=true]:bg-zinc-700 data-[selected=true]:text-indigo-700 dark:data-[selected=true]:text-amber-400 cursor-pointer"
                                                    >
                                                        <Check
                                                            className={`mr-2 h-4 w-4 shrink-0 ${
                                                                starsFilter === star
                                                                    ? "text-indigo-700 dark:text-amber-400 opacity-100"
                                                                    : "opacity-0"
                                                            }`}
                                                        />
                                                        <span className="truncate">{star}</span>
                                                    </CommandItem>
                                                ))}
                                            </CommandGroup>
                                        )}
                                    </CommandList>
                                </Command>
                            </PopoverContent>
                        </Popover>

                        <Popover open={genreOpen} onOpenChange={(open) => { setGenreOpen(open); if (!open) setGenreSearch(""); }}>
                            <PopoverTrigger asChild>
                                <Button
                                    variant="outline"
                                    role="combobox"
                                    aria-expanded={genreOpen}
                                    className={`w-44 justify-between bg-white dark:bg-zinc-800 border-gray-300 dark:border-zinc-700 hover:bg-white dark:hover:bg-zinc-800 hover:border-indigo-400/50 dark:hover:border-amber-400/50 overflow-hidden ${
                                        genreFilter
                                            ? 'text-indigo-700 dark:text-amber-400 border-indigo-500 dark:border-amber-400 hover:text-indigo-800 dark:hover:text-amber-300'
                                            : 'text-gray-500 dark:text-zinc-400 hover:text-gray-600 dark:hover:text-zinc-300'
                                    }`}
                                >
                                    <span className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                                        <Tv className={`w-4 h-4 shrink-0 ${genreFilter ? 'text-indigo-700 dark:text-amber-400' : 'text-indigo-400 dark:text-amber-400/50'}`} />
                                        <span className="truncate text-sm">
                                            {genreFilter ?? "Genre"}
                                        </span>
                                    </span>
                                    {genreFilter ? (
                                        <X
                                            className="w-3.5 h-3.5 shrink-0 ml-1 text-zinc-400 hover:text-gray-900 dark:hover:text-white"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onGenreFilterChange(null);
                                            }}
                                        />
                                    ) : (
                                        <ChevronsUpDown className="w-4 h-4 shrink-0 ml-1 opacity-50" />
                                    )}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent
                                align="start"
                                className="w-56 p-0 bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700"
                            >
                                <Command className="bg-white dark:bg-zinc-900" shouldFilter={false}>
                                    <div className="relative">
                                        <CommandInput
                                            placeholder="Search..."
                                            value={genreSearch}
                                            onValueChange={setGenreSearch}
                                            className="pr-8 text-gray-800 dark:text-zinc-300 placeholder:text-gray-400 dark:placeholder:text-zinc-500 border-gray-200 dark:border-zinc-700"
                                        />
                                        {genreSearch && (
                                            <button
                                                onClick={() => setGenreSearch("")}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <CommandList>
                                        <CommandEmpty className="text-gray-400 dark:text-zinc-500 py-4 text-sm text-center">
                                            No results found.
                                        </CommandEmpty>
                                        <CommandGroup>
                                            {availableGenres
                                              .filter((g) =>
                                                matchesSearch(g, genreSearch)
                                              )
                                              .map((genre) => (
                                                <CommandItem
                                                    key={genre}
                                                    value={genre}
                                                    onSelect={() => {
                                                        onGenreFilterChange(
                                                            genreFilter === genre ? null : genre
                                                        );
                                                        setGenreOpen(false);
                                                    }}
                                                    className="text-gray-700 dark:text-zinc-300 data-[selected=true]:bg-gray-100 dark:data-[selected=true]:bg-zinc-700 data-[selected=true]:text-indigo-700 dark:data-[selected=true]:text-amber-400 cursor-pointer"
                                                >
                                                    <Check
                                                        className={`mr-2 h-4 w-4 shrink-0 ${
                                                            genreFilter === genre
                                                                ? "text-indigo-700 dark:text-amber-400 opacity-100"
                                                                : "opacity-0"
                                                        }`}
                                                    />
                                                    <span className="truncate">{genre}</span>
                                                </CommandItem>
                                            ))}
                                        </CommandGroup>
                                    </CommandList>
                                </Command>
                            </PopoverContent>
                        </Popover>

                        <Popover open={yearOpen} onOpenChange={(open) => { setYearOpen(open); if (!open) setYearSearch(""); }}>
                            <PopoverTrigger asChild>
                                <Button
                                    variant="outline"
                                    role="combobox"
                                    aria-expanded={yearOpen}
                                    className={`w-44 justify-between bg-white dark:bg-zinc-800 border-gray-300 dark:border-zinc-700 hover:bg-white dark:hover:bg-zinc-800 hover:border-indigo-400/50 dark:hover:border-amber-400/50 overflow-hidden ${
                                        yearFilter
                                            ? 'text-indigo-700 dark:text-amber-400 border-indigo-500 dark:border-amber-400 hover:text-indigo-800 dark:hover:text-amber-300'
                                            : 'text-gray-500 dark:text-zinc-400 hover:text-gray-600 dark:hover:text-zinc-300'
                                    }`}
                                >
                                    <span className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                                        <Library className={`w-4 h-4 shrink-0 ${yearFilter ? 'text-indigo-700 dark:text-amber-400' : 'text-indigo-400 dark:text-amber-400/50'}`} />
                                        <span className="truncate text-sm">
                                            {yearFilter ?? "Year"}
                                        </span>
                                    </span>
                                    {yearFilter ? (
                                        <X
                                            className="w-3.5 h-3.5 shrink-0 ml-1 text-zinc-400 hover:text-gray-900 dark:hover:text-white"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onYearFilterChange(null);
                                            }}
                                        />
                                    ) : (
                                        <ChevronsUpDown className="w-4 h-4 shrink-0 ml-1 opacity-50" />
                                    )}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent
                                align="start"
                                className="w-44 p-0 bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700"
                            >
                                <Command className="bg-white dark:bg-zinc-900" shouldFilter={false}>
                                    <div className="relative">
                                        <CommandInput
                                            placeholder="Search year..."
                                            value={yearSearch}
                                            onValueChange={setYearSearch}
                                            className="pr-8 text-gray-800 dark:text-zinc-300 placeholder:text-gray-400 dark:placeholder:text-zinc-500 border-gray-200 dark:border-zinc-700"
                                        />
                                        {yearSearch && (
                                            <button
                                                onClick={() => setYearSearch("")}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <CommandList>
                                        <CommandEmpty className="text-gray-400 dark:text-zinc-500 py-4 text-sm text-center">
                                            No results found.
                                        </CommandEmpty>
                                        <CommandGroup>
                                            {availableYears
                                              .filter((y) =>
                                                String(y).includes(yearSearch)
                                              )
                                              .map((year) => (
                                                <CommandItem
                                                    key={year}
                                                    value={String(year)}
                                                    onSelect={() => {
                                                        onYearFilterChange(
                                                            yearFilter === year ? null : year
                                                        );
                                                        setYearOpen(false);
                                                    }}
                                                    className="text-gray-700 dark:text-zinc-300 data-[selected=true]:bg-gray-100 dark:data-[selected=true]:bg-zinc-700 data-[selected=true]:text-indigo-700 dark:data-[selected=true]:text-amber-400 cursor-pointer"
                                                >
                                                    <Check
                                                        className={`mr-2 h-4 w-4 shrink-0 ${
                                                            yearFilter === year
                                                                ? "text-indigo-700 dark:text-amber-400 opacity-100"
                                                                : "opacity-0"
                                                        }`}
                                                    />
                                                    <span>{year}</span>
                                                </CommandItem>
                                            ))}
                                        </CommandGroup>
                                    </CommandList>
                                </Command>
                            </PopoverContent>
                        </Popover>

                        <Popover open={franchiseOpen} onOpenChange={(open) => { setFranchiseOpen(open); if (!open) setFranchiseSearch(""); }}>
                            <PopoverTrigger asChild>
                                <Button
                                    variant="outline"
                                    role="combobox"
                                    aria-expanded={franchiseOpen}
                                    className={`w-44 justify-between bg-white dark:bg-zinc-800 border-gray-300 dark:border-zinc-700 hover:bg-white dark:hover:bg-zinc-800 hover:border-indigo-400/50 dark:hover:border-amber-400/50 overflow-hidden ${
                                        franchiseFilter != null
                                            ? 'text-indigo-700 dark:text-amber-400 border-indigo-500 dark:border-amber-400 hover:text-indigo-800 dark:hover:text-amber-300'
                                            : 'text-gray-500 dark:text-zinc-400 hover:text-gray-600 dark:hover:text-zinc-300'
                                    }`}
                                >
                                    <span className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                                        <Layers className={`w-4 h-4 shrink-0 ${franchiseFilter != null ? 'text-indigo-700 dark:text-amber-400' : 'text-indigo-400 dark:text-amber-400/50'}`} />
                                        <span className="truncate text-sm">
                                            {franchiseLabel ?? "Franchise"}
                                        </span>
                                    </span>
                                    {franchiseFilter != null ? (
                                        <X
                                            className="w-3.5 h-3.5 shrink-0 ml-1 text-zinc-400 hover:text-gray-900 dark:hover:text-white"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onFranchiseFilterChange(null);
                                            }}
                                        />
                                    ) : (
                                        <ChevronsUpDown className="w-4 h-4 shrink-0 ml-1 opacity-50" />
                                    )}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent
                                align="start"
                                className="w-64 p-0 bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700"
                            >
                                <Command className="bg-white dark:bg-zinc-900" shouldFilter={false}>
                                    <div className="relative">
                                        <CommandInput
                                            placeholder="Search franchise..."
                                            value={franchiseSearch}
                                            onValueChange={setFranchiseSearch}
                                            className="pr-8 text-gray-800 dark:text-zinc-300 placeholder:text-gray-400 dark:placeholder:text-zinc-500 border-gray-200 dark:border-zinc-700"
                                        />
                                        {franchiseSearch && (
                                            <button
                                                onClick={() => setFranchiseSearch("")}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <CommandList>
                                        {franchiseMatches === null ? (
                                            <div className="py-4 px-3 text-xs text-gray-500 dark:text-zinc-500 text-center">
                                                Type to search ({availableFranchises.length} franchises)
                                            </div>
                                        ) : (
                                            <>
                                                <CommandEmpty className="text-gray-400 dark:text-zinc-500 py-4 text-sm text-center">
                                                    No results found.
                                                </CommandEmpty>
                                                <CommandGroup>
                                                    {franchiseMatches.map((f) => (
                                                        <CommandItem
                                                            key={f.id}
                                                            value={f.name}
                                                            onSelect={() => {
                                                                onFranchiseFilterChange(
                                                                    franchiseFilter === f.id ? null : f.id
                                                                );
                                                                setFranchiseOpen(false);
                                                            }}
                                                            className="text-gray-700 dark:text-zinc-300 data-[selected=true]:bg-gray-100 dark:data-[selected=true]:bg-zinc-700 data-[selected=true]:text-indigo-700 dark:data-[selected=true]:text-amber-400 cursor-pointer"
                                                        >
                                                            <Check
                                                                className={`mr-2 h-4 w-4 shrink-0 ${
                                                                    franchiseFilter === f.id
                                                                        ? "text-indigo-700 dark:text-amber-400 opacity-100"
                                                                        : "opacity-0"
                                                                }`}
                                                            />
                                                            <span className="truncate">{f.name}</span>
                                                        </CommandItem>
                                                    ))}
                                                </CommandGroup>
                                            </>
                                        )}
                                    </CommandList>
                                </Command>
                            </PopoverContent>
                        </Popover>

                        {(selectedFilter !== 'all' || directorFilter || starsFilter || genreFilter || yearFilter || franchiseFilter != null) && (
                            <Button
                                variant="ghost"
                                onClick={onResetAllFilters}
                                className="text-gray-700 dark:text-zinc-400 bg-white dark:bg-transparent hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-zinc-700/50 px-1.5 text-xs border border-gray-300 dark:border-transparent"
                            >
                                <X className="w-3 h-3 mr-0.5" />
                                Reset
                            </Button>
                        )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0 pl-3 border-l border-indigo-200 dark:border-zinc-700">
                            <TooltipProvider>
                                <Tooltip>
                                    <TooltipTrigger>
                                        <HelpCircle className="w-5 h-5 text-zinc-500 dark:text-zinc-400 hover:text-indigo-700 dark:hover:text-amber-400 transition-colors" />
                                    </TooltipTrigger>
                                    <TooltipContent
                                        side="left"
                                        className="p-3 max-w-[300px] text-sm leading-relaxed"
                                    >
                                        {pickerMode === 'watchlist'
                                            ? 'Randomly selects a title from your watchlist. The picked title is removed from the watchlist.'
                                            : 'Randomly selects a title from the current filtered list. Watchlist is not affected.'}
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>

                            <div className="flex items-center rounded-md overflow-hidden border border-gray-300 dark:border-zinc-700 text-xs shrink-0">
                                <button
                                    onClick={() => setPickerMode('watchlist')}
                                    className={`px-2.5 py-1.5 transition-colors ${pickerMode === 'watchlist' ? 'bg-indigo-700 dark:bg-amber-400 text-white dark:text-black' : 'bg-white dark:bg-zinc-800 text-gray-500 dark:text-zinc-400 hover:bg-gray-100 dark:hover:bg-zinc-700'}`}
                                >
                                    Watchlist
                                </button>
                                <button
                                    onClick={() => setPickerMode('filtered')}
                                    className={`px-2.5 py-1.5 transition-colors border-l border-gray-300 dark:border-zinc-700 ${pickerMode === 'filtered' ? 'bg-indigo-700 dark:bg-amber-400 text-white dark:text-black' : 'bg-white dark:bg-zinc-800 text-gray-500 dark:text-zinc-400 hover:bg-gray-100 dark:hover:bg-zinc-700'}`}
                                >
                                    Filtered List
                                </button>
                            </div>

                            <motion.div animate={buttonControls}>
                                <Button
                                    onClick={handleRandomMovie}
                                    disabled={isSelecting || pickerPool.length === 0}
                                    className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-500 [transition:background-color_0.5s_ease] relative overflow-hidden group"
                                >
                                    <motion.div
                                        className="absolute inset-0 bg-indigo-600 dark:bg-amber-300 transform origin-left transition-none"
                                        initial={{ scaleX: 0 }}
                                        whileHover={{ scaleX: 1 }}
                                        transition={{ duration: 0.5, ease: [0.4, 0, 0.2, 1] }}
                                    />
                                    <motion.div className="relative flex items-center transition-none">
                                        <Shuffle className="w-4 h-4 mr-2" />
                                        <span>Random Pick</span>
                                    </motion.div>
                                </Button>
                            </motion.div>
                        </div>
                    </div>

                </Container>
            </div>

        </>
    );
}
