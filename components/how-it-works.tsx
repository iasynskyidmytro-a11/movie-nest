"use client";

import { useState, useEffect, useRef } from "react";
import {
    Library, Film, Star, Check, ChevronLeft, ChevronRight,
    Users, Clock, Tags, FileText, BookmarkCheck, Heart, Trash2, Play,
    Video, Type, Globe, Building2, Banknote, TrendingUp, Layers, ListVideo, Trophy,
    User as UserIcon,
} from "lucide-react";
import Image from "next/image";
import { buildPosterUrl } from "@/lib/tmdb";

export interface PreviewMovie {
    title: string;
    posterPath: string | null;
    tmdbRating: number | null;
    year: string | null;
}

const AUTO_DELAY = 4000;
const STEP_COUNT = 3;

/* ── Shared browser-frame shell ──────────────────────────────── */
function BrowserFrame({
    url,
    activeNav,
    children,
}: {
    url: string;
    activeNav: "Nest" | "Planned" | "Search" | "";
    children: React.ReactNode;
}) {
    return (
        <div className="rounded-2xl border border-zinc-200 dark:border-zinc-700 overflow-hidden shadow-lg h-full flex flex-col">
            {/* Browser chrome */}
            <div className="bg-zinc-100 dark:bg-zinc-800 px-4 py-3 flex items-center gap-3 border-b border-zinc-200 dark:border-zinc-700">
                <div className="flex gap-1.5 shrink-0">
                    <span className="w-3 h-3 rounded-full bg-red-400/80" />
                    <span className="w-3 h-3 rounded-full bg-yellow-400/80" />
                    <span className="w-3 h-3 rounded-full bg-green-400/80" />
                </div>
                <div className="flex-1 bg-white dark:bg-zinc-700 rounded-md px-3 py-1 text-xs text-zinc-400 dark:text-zinc-500 select-none">
                    {url}
                </div>
            </div>
            {/* Mini app header */}
            <div className="bg-indigo-300 dark:bg-[#121212] border-b border-indigo-400 dark:border-white/20 px-4 py-2 flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <Film aria-hidden="true" className="h-4 w-4 text-indigo-700 dark:text-amber-400 shrink-0" />
                    <span className="text-xs font-bold tracking-widest text-zinc-800 dark:text-white uppercase">Movie Nest</span>
                </div>
                {activeNav ? (
                    <div className="hidden sm:flex items-center gap-4 text-xs text-zinc-600 dark:text-zinc-400">
                        {(["Nest", "Planned", "Search"] as const).map((nav) => (
                            <span key={nav} className={nav === activeNav ? "font-semibold text-indigo-700 dark:text-amber-400" : ""}>{nav}</span>
                        ))}
                        <div className="w-6 h-6 rounded-full bg-indigo-200 dark:bg-zinc-700 flex items-center justify-center text-[0.625rem] font-semibold text-indigo-700 dark:text-zinc-300">U</div>
                    </div>
                ) : (
                    <div className="hidden sm:flex items-center gap-3 text-xs">
                        <span className="text-zinc-600 dark:text-zinc-400">Sign in</span>
                        <span className="bg-indigo-700 dark:bg-amber-400 text-white dark:text-black font-semibold px-3 py-1 rounded-lg">Get started</span>
                    </div>
                )}
            </div>
            <div className="bg-indigo-50 dark:bg-[#141414] flex-1 flex flex-col">{children}</div>
        </div>
    );
}

/* ── Step 1: Nest preview ────────────────────────────────────── */

interface NestDetail {
    tagline: string;
    director: string;
    actors: string;
    genre: string;
    country: string;
    production: string;
    awards: string | null;
    type: "Movie" | "Series";
    runtime: string | null;
    budget: string | null;
    revenue: string | null;
    seasons: number | null;
    episodes: number | null;
    episodeRuntime: number | null;
    overview: string;
}

const NEST_DETAILS: NestDetail[] = [
    {
        tagline: "Why So Serious?",
        director: "Christopher Nolan",
        actors: "Christian Bale * Heath Ledger * Aaron Eckhart",
        genre: "Action, Crime, Drama",
        country: "USA, UK",
        production: "Warner Bros. Pictures",
        awards: "Academy Award for Best Supporting Actor",
        type: "Movie", runtime: "152 min", budget: "$185M", revenue: "$1.0B",
        seasons: null, episodes: null, episodeRuntime: null,
        overview: "Batman raises the stakes in his war on crime against the Joker, a criminal mastermind who plunges Gotham into anarchy.",
    },
    {
        tagline: "Your mind is the scene of the crime.",
        director: "Christopher Nolan",
        actors: "Leonardo DiCaprio * Joseph Gordon-Levitt * Elliot Page",
        genre: "Sci-Fi, Action, Thriller",
        country: "USA, UK",
        production: "Legendary Pictures, Syncopy",
        awards: "4 Academy Awards incl. Visual Effects",
        type: "Movie", runtime: "148 min", budget: "$160M", revenue: "$836M",
        seasons: null, episodes: null, episodeRuntime: null,
        overview: "A thief who steals corporate secrets through dream-sharing technology is given the inverse task of planting an idea into a C.E.O.'s mind.",
    },
    {
        tagline: "Mankind was born on Earth. It was never meant to die here.",
        director: "Christopher Nolan",
        actors: "Matthew McConaughey * Anne Hathaway * Jessica Chastain",
        genre: "Sci-Fi, Drama, Adventure",
        country: "USA, UK",
        production: "Legendary Pictures, Syncopy",
        awards: "Academy Award for Best Visual Effects",
        type: "Movie", runtime: "169 min", budget: "$165M", revenue: "$773M",
        seasons: null, episodes: null, episodeRuntime: null,
        overview: "A team of explorers travel through a wormhole in space in an attempt to ensure humanity's survival as Earth becomes uninhabitable.",
    },
    {
        tagline: "Act like you own the place.",
        director: "Bong Joon-ho",
        actors: "Song Kang-ho * Lee Sun-kyun * Cho Yeo-jeong",
        genre: "Thriller, Drama, Comedy",
        country: "South Korea",
        production: "Barunson E&A",
        awards: "4 Academy Awards incl. Best Picture",
        type: "Movie", runtime: "132 min", budget: "$11.4M", revenue: "$258M",
        seasons: null, episodes: null, episodeRuntime: null,
        overview: "A poor family schemes to become entangled with a wealthy family living in their hilltop villa by infiltrating their household one by one.",
    },
    {
        tagline: "The key to the future is finally unearthed.",
        director: "Denis Villeneuve",
        actors: "Ryan Gosling * Harrison Ford * Ana de Armas",
        genre: "Sci-Fi, Drama, Mystery",
        country: "USA, Canada",
        production: "Alcon Entertainment, Columbia Pictures",
        awards: "5 Academy Awards incl. Cinematography",
        type: "Movie", runtime: "164 min", budget: "$150M", revenue: "$260M",
        seasons: null, episodes: null, episodeRuntime: null,
        overview: "A blade runner must pursue replicants hiding among humans in a dystopian Los Angeles thirty years after the events of the first film.",
    },
    {
        tagline: "Long live the fighters.",
        director: "Denis Villeneuve",
        actors: "Timothée Chalamet * Zendaya * Rebecca Ferguson",
        genre: "Sci-Fi, Adventure, Drama",
        country: "USA",
        production: "Legendary Pictures, Warner Bros.",
        awards: null,
        type: "Movie", runtime: "166 min", budget: "$190M", revenue: "$711M",
        seasons: null, episodes: null, episodeRuntime: null,
        overview: "Paul Atreides unites with Chani and the Fremen to seek revenge against the conspirators who destroyed his family.",
    },
    {
        tagline: "Change the things you can.",
        director: "Vince Gilligan",
        actors: "Bryan Cranston * Aaron Paul * Anna Gunn",
        genre: "Crime, Drama, Thriller",
        country: "USA",
        production: "Sony Pictures Television, AMC Studios",
        awards: "16 Emmy Awards, 2 Golden Globes",
        type: "Series", runtime: null, budget: null, revenue: null,
        seasons: 5, episodes: 62, episodeRuntime: 47,
        overview: "A high school chemistry teacher diagnosed with cancer turns to producing methamphetamine to provide for his family.",
    },
    {
        tagline: "All the pieces matter.",
        director: "David Simon",
        actors: "Dominic West * Lance Reddick * Idris Elba",
        genre: "Crime, Drama",
        country: "USA",
        production: "HBO Entertainment",
        awards: "Peabody Award, AFI Top 10 TV Series",
        type: "Series", runtime: null, budget: null, revenue: null,
        seasons: 5, episodes: 60, episodeRuntime: 59,
        overview: "The Baltimore drug scene as seen through the eyes of drug dealers and law enforcement, exposing the city's broken institutions.",
    },
    {
        tagline: "The truth doesn't care about our needs.",
        director: "Craig Mazin",
        actors: "Jared Harris * Stellan Skarsgård * Emily Watson",
        genre: "Drama, History, Thriller",
        country: "UK, USA",
        production: "HBO Entertainment, Sister Pictures",
        awards: "Emmy Award for Outstanding Limited Series",
        type: "Series", runtime: null, budget: null, revenue: null,
        seasons: 1, episodes: 5, episodeRuntime: 65,
        overview: "In April 1986, an explosion at the Chernobyl nuclear power plant becomes one of the world's worst man-made catastrophes.",
    },
];

/* ── Mini InfoRow — mirrors real InfoRow exactly, scaled down ── */
function MiniInfoRow({
    icon: Icon, label, value, accent = false, multiline = false,
}: {
    icon: React.ComponentType<{ className?: string }>;
    label: string; value: string; accent?: boolean; multiline?: boolean;
}) {
    return (
        <div className="flex items-center gap-2 p-2 rounded-xl bg-indigo-50 dark:bg-zinc-800/30 border border-indigo-200 dark:border-zinc-700/30">
            <Icon className="h-3.5 w-3.5 text-indigo-700 dark:text-amber-400 shrink-0" />
            <div className="min-w-0 flex-1">
                <p className="text-[0.5625rem] text-gray-500 dark:text-zinc-500 leading-none mb-0.5">{label}</p>
                <p className={`text-[0.625rem] font-medium leading-snug ${multiline ? "line-clamp-2" : "truncate"} ${accent ? "text-indigo-700 dark:text-yellow-300" : "text-gray-800 dark:text-zinc-200"}`}>
                    {value}
                </p>
            </div>
        </div>
    );
}

/* ── Mini Button — mirrors real Button variant="outline" ── */
function MiniBtn({
    icon: Icon, label, variant = "outline",
}: {
    icon: React.ComponentType<{ className?: string }>;
    label: string;
    variant?: "filled" | "outline" | "red" | "orange" | "sky";
}) {
    const cls = {
        filled:  "bg-indigo-700 dark:bg-amber-400 text-white dark:text-black border-transparent hover:bg-indigo-800 dark:hover:bg-amber-500",
        outline: "border-indigo-300 dark:border-amber-400/50 text-indigo-700 dark:text-amber-400 bg-white dark:bg-transparent hover:bg-indigo-50 dark:hover:bg-amber-400/10",
        red:     "border-red-300 dark:border-red-400/50 text-red-500 dark:text-red-400 bg-white dark:bg-transparent hover:bg-red-50 dark:hover:bg-red-400/10",
        orange:  "border-orange-400 dark:border-orange-500/50 text-orange-600 dark:text-orange-400 bg-white dark:bg-transparent hover:bg-orange-50 dark:hover:bg-orange-500/10",
        sky:     "border-sky-500 dark:border-sky-400 text-sky-600 dark:text-sky-400 bg-white dark:bg-transparent hover:bg-sky-50 dark:hover:bg-sky-400/10",
    }[variant];
    return (
        <div className={`w-full flex items-center justify-center gap-1.5 text-[0.5625rem] font-medium py-1.5 px-2 rounded-lg border ${cls}`}>
            <Icon className="h-3 w-3 shrink-0" />{label}
        </div>
    );
}

function NestPreview({ movies }: { movies: PreviewMovie[] }) {
    const list = movies.slice(0, 18);
    const [selected, setSelected] = useState(0);
    const movie = list[selected] ?? list[0];
    const d = NEST_DETAILS[selected % NEST_DETAILS.length];

    // No catalogue preview (database unreachable or empty): keep the frame,
    // show nothing inside. `movie` is undefined then and must not be read.
    if (!movie) {
        return (
            <BrowserFrame url="homemovienest.app/nest" activeNav="Nest">
                <div className="flex-1" />
            </BrowserFrame>
        );
    }

    return (
        <BrowserFrame url="homemovienest.app/nest" activeNav="Nest">
            <div className="flex-1 flex gap-3 p-3">

                {/* ── Left: exact mini MediaList ── */}
                <div className="w-[38%] shrink-0 flex flex-col bg-indigo-50/80 dark:bg-gray-800/80 backdrop-blur-sm p-2 rounded-lg border border-indigo-200 dark:border-transparent">

                    {/* Search + Sort row */}
                    <div className="flex gap-1.5 mb-2">
                        <div className="flex-1 bg-gray-100 dark:bg-gray-900/90 border border-gray-300 dark:border-gray-600 rounded px-2 py-1 text-[0.5625rem] text-gray-400 dark:text-white/30">
                            Search titles...
                        </div>
                        <div className="text-[0.5625rem] px-2 py-1 bg-gray-100 dark:bg-gray-900/90 border border-gray-300 dark:border-gray-600 rounded text-gray-700 dark:text-gray-200 whitespace-nowrap">
                            Rating ↓
                        </div>
                    </div>

                    <ul className="flex-1 space-y-0.5 overflow-y-auto">
                        {list.map((m, i) => (
                            <li key={m.title}>
                                <button
                                    type="button"
                                    onClick={() => setSelected(i)}
                                    className={`w-full text-left flex justify-between items-center py-1 px-2 rounded cursor-pointer transition-colors ${
                                        i === selected
                                            ? "bg-indigo-500 dark:bg-gray-700/90"
                                            : "hover:bg-indigo-300 dark:hover:bg-gray-700/70"
                                    }`}
                                >
                                    <span className={`text-[0.625rem] font-medium truncate flex-1 mr-2 ${i === selected ? "text-white" : "text-gray-900 dark:text-gray-200"}`}>
                                        {m.title}
                                    </span>
                                    <span className={`text-[0.625rem] font-bold shrink-0 ${i === selected ? "text-white" : "text-indigo-700 dark:text-yellow-300"}`}>
                                        {m.tmdbRating?.toFixed(1)}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>

                    {/* Pagination */}
                    <div className="flex justify-center items-center gap-2 mt-2 pt-1.5 border-t border-gray-200 dark:border-gray-700/50">
                        <span className="text-[0.5625rem] text-gray-500 dark:text-gray-400">← Prev</span>
                        <span className="text-[0.5625rem] text-gray-600 dark:text-gray-300">1 / 4</span>
                        <span className="text-[0.5625rem] text-gray-500 dark:text-gray-400">Next →</span>
                    </div>
                </div>

                {/* ── Right: exact mini MediaDetails ── */}
                <div className="flex-1 min-w-0 bg-indigo-100/80 dark:bg-zinc-900/40 backdrop-blur-sm p-3 rounded-2xl border border-gray-200 dark:border-zinc-800/50">

                    <h3 className="text-sm font-bold bg-gradient-to-r from-gray-900 to-gray-600 dark:from-white dark:to-zinc-400 bg-clip-text text-transparent leading-tight truncate mb-0.5">
                        {movie.title}
                    </h3>
                    <p className="text-[0.5625rem] italic text-gray-500 dark:text-zinc-400 mb-2 truncate">
                        &ldquo;{d.tagline}&rdquo;
                    </p>

                    {/* Info rows + poster and buttons */}
                    <div className="flex gap-3">

                        {/* Info rows */}
                        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                            <MiniInfoRow icon={Video}      label="Director"    value={d.director} />
                            <MiniInfoRow icon={Users}      label="Stars"       value={d.actors} />
                            <div className="grid grid-cols-2 gap-1.5">
                                <MiniInfoRow icon={Star}   label="TMDB Rating" value={`${movie.tmdbRating?.toFixed(1)}/10`} accent />
                                <MiniInfoRow icon={Film}   label="Year"        value={movie.year ?? "-"} />
                            </div>
                            <MiniInfoRow icon={Tags}       label="Genre"       value={d.genre} />
                            <MiniInfoRow icon={Globe}      label="Country"     value={d.country} />
                            <MiniInfoRow icon={Building2}  label="Production"  value={d.production} />
                            <div className="grid grid-cols-2 gap-1.5">
                                <MiniInfoRow icon={Type}   label="Type"        value={d.type} />
                                <MiniInfoRow icon={Clock}  label="Runtime"     value={d.type === "Movie" ? (d.runtime ?? "-") : `${d.episodeRuntime ?? "-"} min/ep`} />
                            </div>
                            {d.type === "Movie" && (
                                <div className="grid grid-cols-2 gap-1.5">
                                    <MiniInfoRow icon={Banknote}    label="Budget"   value={d.budget ?? "-"} />
                                    <MiniInfoRow icon={TrendingUp}  label="Revenue"  value={d.revenue ?? "-"} />
                                </div>
                            )}
                            {d.type === "Series" && (
                                <div className="grid grid-cols-2 gap-1.5">
                                    <MiniInfoRow icon={Layers}    label="Seasons"  value={d.seasons != null ? String(d.seasons) : "-"} />
                                    <MiniInfoRow icon={ListVideo} label="Episodes" value={d.episodes != null ? String(d.episodes) : "-"} />
                                </div>
                            )}
                            {d.awards && (
                                <MiniInfoRow icon={Trophy} label="Awards" value={d.awards} />
                            )}
                            <MiniInfoRow icon={FileText}   label="Description" value={d.overview} multiline />
                        </div>

                        {/* Poster + buttons */}
                        <div className="shrink-0 flex flex-col gap-1.5 w-[12.5rem]">
                            <MiniBtn icon={Play}          label="Watch Trailer"    variant="orange" />
                            <div className="relative aspect-[2/3] rounded-2xl overflow-hidden bg-zinc-200 dark:bg-zinc-800">
                                {movie.posterPath && (
                                    <Image
                                        src={buildPosterUrl(movie.posterPath, 'w500') ?? ''}
                                        alt={movie.title}
                                        fill
                                        loading="eager"
                                        className="object-cover"
                                        sizes="(min-resolution: 1.5dppx) 400px, 200px"
                                    />
                                )}
                                <div className="absolute inset-0 bg-gradient-to-t from-gray-900/30 dark:from-zinc-900/50 to-transparent" />
                            </div>
                            <MiniBtn icon={BookmarkCheck} label="In Watchlist"     variant="filled" />
                            <MiniBtn icon={Heart}         label="Move to Planned" variant="sky" />
                            <hr className="border-gray-400 dark:border-zinc-700 my-0.5" />
                            <MiniBtn icon={Trash2}        label="Delete"           variant="red" />
                        </div>
                    </div>
                </div>
            </div>
        </BrowserFrame>
    );
}

/* ── Step 2: Top by era preview ──────────────────────────────── */
// Mocks /top-movies in Year/Decade mode. The Movies/Series toggle is
// interactive: it switches both the toolbar (Year vs Decade, Top Rated +
// Top Grossing vs rating only) and the grid data. 2010 and "1990s" are
// fixed examples, not tied to today.
function TopByEraPreview({ movies, series }: { movies: PreviewMovie[]; series: PreviewMovie[] }) {
    const [mediaType, setMediaType] = useState<'movie' | 'tv'>('movie');
    const isTv = mediaType === 'tv';
    const grid = (isTv ? series : movies).slice(0, 5);
    const url = isTv
        ? 'homemovienest.app/top-movies?mediaType=tv&mode=decade&decade=1990'
        : 'homemovienest.app/top-movies?mode=year&year=2010';
    return (
        <BrowserFrame url={url} activeNav="">
            <div className="flex-1 flex flex-col p-3 gap-2 min-h-0">
                {/* Movies | Series toggle (interactive), styled as a
                    segmented control so it reads as a toggle, not a label. */}
                <div className="flex items-center justify-center shrink-0">
                    <div className="inline-flex items-center gap-1 p-1 rounded-full bg-zinc-100 dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 shadow-sm">
                        <button
                            type="button"
                            onClick={() => setMediaType('movie')}
                            aria-pressed={!isTv}
                            className={`px-4 py-1 rounded-full text-[0.625rem] font-bold uppercase tracking-wider transition-all
                                ${!isTv
                                    ? 'bg-indigo-700 dark:bg-amber-400 text-white dark:text-black shadow'
                                    : 'text-zinc-500 dark:text-zinc-400 hover:text-indigo-700 dark:hover:text-amber-400'}`}
                        >
                            Movies
                        </button>
                        <button
                            type="button"
                            onClick={() => setMediaType('tv')}
                            aria-pressed={isTv}
                            className={`px-4 py-1 rounded-full text-[0.625rem] font-bold uppercase tracking-wider transition-all
                                ${isTv
                                    ? 'bg-indigo-700 dark:bg-amber-400 text-white dark:text-black shadow'
                                    : 'text-zinc-500 dark:text-zinc-400 hover:text-indigo-700 dark:hover:text-amber-400'}`}
                        >
                            Series
                        </button>
                    </div>
                </div>

                {/* Toolbar row — Mode | Year/Decade picker | Sort | Size */}
                <div className="bg-white dark:bg-zinc-800/60 border border-indigo-200 dark:border-zinc-700 rounded-lg p-2.5 flex flex-wrap items-center gap-2 shrink-0">
                    <FilterChip icon={Trophy} label="All-Time" />
                    <FilterChip icon={Clock}  label={isTv ? 'Decade' : 'Year'} active />
                    {/* Year/Decade navigator */}
                    <span className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-zinc-100 dark:bg-zinc-900/60 text-[0.6875rem] font-bold text-indigo-700 dark:text-amber-400">
                        <ChevronLeft className="w-3.5 h-3.5" />
                        {isTv ? '1990s' : '2010'}
                        <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                    <span className="mx-1 h-5 w-px bg-zinc-200 dark:bg-zinc-700" />
                    {/* Sort tabs — TV is rating-only (TMDB has no series revenue) */}
                    <FilterChip icon={Star} label="Top Rated" active />
                    {!isTv && <FilterChip icon={TrendingUp} label="Top Grossing" />}
                    <span className="mx-1 h-5 w-px bg-zinc-200 dark:bg-zinc-700" />
                    {/* Size */}
                    <FilterChip icon={Layers} label="Top 10" active />
                    <FilterChip icon={ListVideo} label="Top 100" />
                </div>

                {/* Top 10 ranked grid — fills remaining space */}
                <div className="flex-1 bg-indigo-50/80 dark:bg-zinc-800/60 rounded-lg p-2 min-h-0">
                    <div className="grid grid-cols-5 gap-2 h-full">
                        {grid.map((m, i) => (
                            <div key={m.title} className="flex flex-col gap-1 min-w-0">
                                <div className="relative aspect-[2/3] rounded-md overflow-hidden bg-zinc-200 dark:bg-zinc-800">
                                    {m.posterPath && (
                                        // Raw <img> on purpose, as for TMDB posters
                                        // elsewhere: TMDB is already a CDN, and
                                        // Next's image proxy re-encodes each variant,
                                        // which visibly compressed these small cards
                                        // even at quality=100.
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img
                                            src={buildPosterUrl(m.posterPath, 'w500')}
                                            alt={m.title}
                                            loading="lazy"
                                            decoding="async"
                                            className="absolute inset-0 w-full h-full object-cover"
                                        />
                                    )}
                                    <span className="absolute top-1 left-1 inline-flex items-center justify-center w-5 h-5 rounded-full bg-black/75 text-white text-[0.5625rem] font-bold backdrop-blur-sm">
                                        {i + 1}
                                    </span>
                                    <span className="absolute top-1 right-1 inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[0.5rem] font-bold bg-black/70 text-white">
                                        <Star className="w-2 h-2 fill-current" />
                                        {m.tmdbRating?.toFixed(1)}
                                    </span>
                                </div>
                                <p className="text-[0.5rem] font-medium text-zinc-700 dark:text-zinc-300 line-clamp-1">{m.title}</p>
                                <p className="text-[0.4375rem] text-zinc-500 dark:text-zinc-400 leading-none">{m.year}</p>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </BrowserFrame>
    );
}

function FilterChip({ icon: Icon, label, active }: { icon: typeof Film; label: string; active?: boolean }) {
    return (
        <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[0.6875rem] font-medium border
                ${active
                    ? 'bg-indigo-100 dark:bg-amber-400/15 text-indigo-700 dark:text-amber-400 border-indigo-400 dark:border-amber-400/60'
                    : 'bg-zinc-100 dark:bg-zinc-900/60 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700'}`}
        >
            <Icon className="w-3.5 h-3.5 shrink-0" />
            {label}
        </span>
    );
}

/* ── Step 3: People preview — James Cameron with active Filmography tab ── */
// Mocks the Filmography tab of /people/{id} with the real FilmoCard
// layout (people-explorer.tsx), in a 3 × 4 grid that stays readable
// inside the home page panel.
type TalentFilm = { tmdbId: number; title: string; posterPath: string | null; tmdbRating: number | null; year: string | null };

function TalentPreview({ films }: { films: TalentFilm[] }) {
    // Status by index, in the order of CAMERON_TMDB_IDS in
    // lib/home-preview.ts; every state appears several times.
    const STATUSES: Array<'nest' | 'wishlist' | 'none'> = [
        'nest',     // Terminator 2: Judgment Day
        'nest',     // Aliens
        'nest',     // Titanic
        'nest',     // The Terminator
        'nest',     // Avatar
        'wishlist', // Avatar: The Way of Water
        'none',     // Avatar: Fire and Ash
        'wishlist', // The Abyss
        'nest',     // True Lies
        'none',     // Aliens of the Deep
        'wishlist', // Alita: Battle Angel
        'wishlist', // Terminator: Dark Fate
    ];
    const grid = films.slice(0, 12);

    return (
        <BrowserFrame url="homemovienest.app/people/james-cameron" activeNav="">
            <div className="flex-1 flex flex-col p-3 gap-2 min-h-0">
                {/* Compact search bar — anchors the page to /people */}
                <div className="flex items-center gap-2 bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg px-2.5 py-1.5 shrink-0">
                    <UserIcon className="w-3 h-3 text-zinc-400 shrink-0" />
                    <span className="text-[0.5625rem] text-zinc-400 dark:text-zinc-500 flex-1 truncate">Search directors, actors, writers…</span>
                </div>

                {/* Person header */}
                <div className="flex items-center gap-3 bg-indigo-50/80 dark:bg-zinc-800/60 rounded-lg p-2.5 shrink-0">
                    <div className="w-12 h-12 rounded-full bg-gradient-to-br from-indigo-500 via-purple-500 to-fuchsia-500 dark:from-amber-400 dark:via-orange-400 dark:to-rose-400 flex items-center justify-center text-sm font-bold text-white dark:text-black shrink-0 shadow-md">
                        JC
                    </div>
                    <div className="flex flex-col min-w-0 flex-1">
                        <span className="text-xs font-bold text-zinc-900 dark:text-zinc-100 truncate">
                            James Cameron
                        </span>
                        <span className="text-[0.625rem] text-zinc-500 dark:text-zinc-400">
                            Director · Writer · Producer · Born 1954
                        </span>
                    </div>
                </div>

                {/* Tabs row — Filmography active */}
                <div className="flex items-center gap-1 border-b border-zinc-200 dark:border-zinc-700 shrink-0">
                    <span className="px-3 py-1.5 text-[0.625rem] font-medium text-zinc-500 dark:text-zinc-400 border-b-2 border-transparent">
                        Info
                    </span>
                    <span className="px-3 py-1.5 text-[0.625rem] font-bold text-indigo-700 dark:text-amber-400 border-b-2 border-indigo-700 dark:border-amber-400">
                        Filmography · {grid.length}
                    </span>
                </div>

                {/* Role filter pills and sort, like the real /people
                    Filmography toolbar. Writer is shown active: the grid
                    below is Cameron's writer credits. */}
                <div className="flex items-center justify-between gap-2 shrink-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <RolePill active={false}>All <span className="opacity-60">(36)</span></RolePill>
                        <RolePill active={false}>Actor <span className="opacity-60">(9)</span></RolePill>
                        <RolePill active={false}>Director <span className="opacity-60">(17)</span></RolePill>
                        <RolePill active>Writer <span className="opacity-80">(24)</span></RolePill>
                    </div>
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[0.625rem] font-semibold bg-indigo-100 dark:bg-amber-400/15 text-indigo-700 dark:text-amber-400 border border-indigo-400 dark:border-amber-400/60 shrink-0">
                        <Star className="w-3 h-3 fill-current" />
                        Top Rated
                    </span>
                </div>

                {/* Filmography 3×4 grid of FilmoCard-like cards;
                    `auto-rows-fr` stretches the rows to fill the block. */}
                <div className="flex-1 bg-indigo-50/80 dark:bg-zinc-800/60 rounded-lg p-2 min-h-0">
                    <ul className="grid grid-cols-3 grid-rows-4 auto-rows-fr gap-2 h-full">
                        {grid.map((f, i) => (
                            <FilmoMiniCard key={f.tmdbId} film={f} status={STATUSES[i] ?? 'none'} />
                        ))}
                    </ul>
                </div>
            </div>
        </BrowserFrame>
    );
}

function RolePill({ active, children }: { active?: boolean; children: React.ReactNode }) {
    return (
        <span
            className={`px-2.5 py-1 rounded-md text-[0.625rem] font-semibold transition-colors
                ${active
                    ? 'bg-indigo-700 dark:bg-amber-400 text-white dark:text-black shadow-sm'
                    : 'bg-zinc-100 dark:bg-zinc-800/60 text-zinc-600 dark:text-zinc-400 border border-zinc-200 dark:border-zinc-700'}`}
        >
            {children}
        </span>
    );
}

function FilmoMiniCard({
    film,
    status,
}: {
    film:   TalentFilm;
    status: 'nest' | 'wishlist' | 'none';
}) {
    return (
        <li className="relative flex overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-700/60 bg-white dark:bg-zinc-900/60 shadow-sm">
            {/* Poster — left column, fixed width */}
            <div className="relative w-14 shrink-0 bg-zinc-200 dark:bg-zinc-800">
                {film.posterPath ? (
                    // Raw <img> mirrors the rest of the codebase (TMDB
                    // CDN delivers directly; Next /image proxy adds
                    // visible compression on small thumbs).
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                        src={buildPosterUrl(film.posterPath, 'w185')}
                        alt={film.title}
                        loading="lazy"
                        decoding="async"
                        className="absolute inset-0 w-full h-full object-cover"
                    />
                ) : (
                    <div className="absolute inset-0 flex items-center justify-center">
                        <Film className="w-4 h-4 text-zinc-400" />
                    </div>
                )}
            </div>

            {/* Info column */}
            <div className="flex-1 min-w-0 p-2 flex flex-col gap-1">
                {/* Title + status badge */}
                <div className="flex items-start gap-1.5">
                    <h5 className="text-[0.625rem] font-bold text-zinc-900 dark:text-zinc-100 leading-snug line-clamp-2 flex-1">
                        {film.title}
                    </h5>
                    {status === 'nest' && (
                        <span
                            title="In your Nest"
                            className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[0.5rem] font-bold uppercase tracking-wide bg-emerald-600 text-white border border-emerald-400/60 leading-none"
                        >
                            <Check className="w-2 h-2 stroke-[3]" /> Nest
                        </span>
                    )}
                    {status === 'wishlist' && (
                        <span
                            title="In your Planned list"
                            className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[0.5rem] font-bold uppercase tracking-wide bg-sky-600 text-white border border-sky-400/60 leading-none"
                        >
                            <Check className="w-2 h-2 stroke-[3]" /> Planned
                        </span>
                    )}
                </div>

                {/* Year + rating */}
                <div className="flex items-center gap-2 leading-none">
                    {film.year && (
                        <span className="text-[0.5rem] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                            {film.year}
                        </span>
                    )}
                    {film.tmdbRating != null && (
                        <span className="inline-flex items-center gap-0.5 text-[0.5625rem] font-bold text-indigo-700 dark:text-amber-400">
                            <Star className="w-2.5 h-2.5 fill-current" />
                            {film.tmdbRating.toFixed(1)}
                        </span>
                    )}
                </div>

                {/* Action buttons — different for each state */}
                <div className="flex items-center gap-1 mt-auto">
                    {status === 'wishlist' && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[0.5rem] font-semibold border border-emerald-500 dark:border-emerald-400/60 text-emerald-600 dark:text-emerald-400 bg-white dark:bg-transparent">
                            → Move to Nest
                        </span>
                    )}
                    {status === 'none' && (
                        <>
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[0.5rem] font-semibold border border-emerald-500 dark:border-emerald-400/60 bg-white dark:bg-transparent text-emerald-600 dark:text-emerald-400">
                                + Nest
                            </span>
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[0.5rem] font-semibold border border-sky-500 dark:border-sky-400/60 text-sky-600 dark:text-sky-400 bg-white dark:bg-transparent">
                                + Planned
                            </span>
                        </>
                    )}
                </div>
            </div>
        </li>
    );
}

/* ── Main component ──────────────────────────────────────────── */
export function HowItWorks({
    searchPreview,
    nestPreview,
    seriesPreview,
    talentPreview,
}: {
    // Top-grossing movies (5) — drives the Step 2 Top-by-era preview
    // when the Movies toggle is active (recognisable big-name titles).
    searchPreview:  PreviewMovie[];
    // Top-rated movies with vote-count floor (up to 20) — drives the
    // Step 1 NestPreview's full library grid + detail panel.
    nestPreview:    PreviewMovie[];
    // Top-rated TV series (5) — drives the Step 2 Top-by-era preview
    // when the Series toggle is active.
    seriesPreview:  PreviewMovie[];
    // Cameron's filmography (up to 12) for Step 3's 3×4 FilmoCard grid.
    // Server resolves TMDB ids → catalog rows in lib/home-preview.ts.
    talentPreview:  Array<{ tmdbId: number; title: string; posterPath: string | null; tmdbRating: number | null; year: string | null }>;
}) {
    const [active, setActive] = useState(0);
    const [isPaused, setIsPaused] = useState(false);
    const [progressKey, setProgressKey] = useState(0);
    // ms elapsed within the current step before the last pause
    const elapsedRef = useRef(0);
    // timestamp when the current running segment started
    const segmentStartRef = useRef(Date.now());
    const hoverResumeRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const steps = [
        {
            icon: Library,
            step: 1,
            title: "Catalogue your films",
            description: "Save titles to your Nest (main collection) or Planned (future picks), manage your library, and get random rewatch suggestions anytime. 🎥",
            content: <NestPreview movies={nestPreview} />,
        },
        {
            icon: Trophy,
            step: 2,
            title: "Explore tops by era",
            description: "Explore top movies & series by year or decade (1874-today): Top Rated, Top Grossing, or All-Time. 🎬",
            content: <TopByEraPreview movies={searchPreview} series={seriesPreview} />,
        },
        {
            icon: Users,
            step: 3,
            title: "Explore further by talent",
            description: "Explore director, actor, and writer filmographies with your library status on every title. People leaderboards show the top creators in your collection. 🎭",
            content: <TalentPreview films={talentPreview} />,
        },
    ];

    // Auto-advance: fires after the remaining time for the current step
    useEffect(() => {
        if (isPaused) return;
        const remaining = Math.max(0, AUTO_DELAY - elapsedRef.current);
        const id = setTimeout(() => {
            elapsedRef.current = 0;
            segmentStartRef.current = Date.now();
            setProgressKey(k => k + 1);
            setActive(a => (a + 1) % STEP_COUNT);
        }, remaining);
        return () => clearTimeout(id);
    }, [active, isPaused]);

    // Cleanup on unmount
    useEffect(() => {
        return () => { if (hoverResumeRef.current) clearTimeout(hoverResumeRef.current); };
    }, []);

    const handleMouseEnter = () => {
        if (hoverResumeRef.current) { clearTimeout(hoverResumeRef.current); hoverResumeRef.current = null; }
        elapsedRef.current += Date.now() - segmentStartRef.current;
        setIsPaused(true);
    };

    const handleMouseLeave = () => {
        hoverResumeRef.current = setTimeout(() => {
            segmentStartRef.current = Date.now();
            setProgressKey(k => k + 1);
            setIsPaused(false);
            hoverResumeRef.current = null;
        }, 1000);
    };

    const handleClick = (i: number) => {
        if (hoverResumeRef.current) { clearTimeout(hoverResumeRef.current); hoverResumeRef.current = null; }
        elapsedRef.current = 0;
        segmentStartRef.current = Date.now();
        setProgressKey(k => k + 1);
        setActive(i);
        // mouse is still over the component so isPaused stays true until mouse leaves
    };

    return (
        <div onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave}>
            {/* Horizontal tabs */}
            <div className="grid grid-cols-3 gap-3 mb-2">
                {steps.map(({ icon: Icon, step, title }, i) => (
                    <button
                        key={step}
                        onClick={() => handleClick(i)}
                        className={`relative text-left rounded-2xl p-4 sm:p-5 border transition-all duration-200 overflow-hidden cursor-pointer ${
                            active === i
                                ? "bg-white dark:bg-zinc-900 border-indigo-400 dark:border-amber-400/50 shadow-lg shadow-indigo-100/80 dark:shadow-amber-400/5"
                                : "bg-white/60 dark:bg-zinc-900/40 border-zinc-300 dark:border-white/10 hover:bg-white dark:hover:bg-zinc-900/70 hover:border-indigo-300 dark:hover:border-amber-400/30 hover:shadow-md"
                        }`}
                    >
                        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                            <div className={`relative flex items-center justify-center w-12 h-12 rounded-xl shrink-0 transition-colors ${
                                active === i
                                    ? "bg-indigo-100 dark:bg-amber-400/10 border border-indigo-300 dark:border-amber-400/30"
                                    : "bg-zinc-100 dark:bg-zinc-800/60 border border-zinc-200 dark:border-white/8"
                            }`}>
                                <Icon className={`h-6 w-6 transition-colors ${active === i ? "text-indigo-600 dark:text-amber-400" : "text-zinc-500 dark:text-zinc-400"}`} />
                                <span className={`absolute -top-1.5 -right-1.5 text-[0.5625rem] font-bold rounded-full w-4 h-4 flex items-center justify-center leading-none transition-colors ${
                                    active === i ? "bg-indigo-600 dark:bg-amber-400 text-white dark:text-black" : "bg-zinc-300 dark:bg-zinc-600 text-zinc-600 dark:text-zinc-300"
                                }`}>{step}</span>
                            </div>
                            <span className={`text-sm font-semibold leading-tight transition-colors ${active === i ? "text-zinc-900 dark:text-white" : "text-zinc-600 dark:text-zinc-400"}`}>
                                {title}
                            </span>
                        </div>
                        {/* Progress bar — uses negative animationDelay to resume from where it paused */}
                        {active === i && (
                            <span
                                key={`${active}-${progressKey}`}
                                className="absolute bottom-0 left-0 h-[3px] rounded-b-sm"
                                style={isPaused
                                    ? { width: `${Math.min(100, (elapsedRef.current / AUTO_DELAY) * 100)}%`, background: "var(--progress-color, #a5b4fc)", opacity: 0.4 }
                                    : { background: "var(--progress-color, #4f46e5)", animation: `hiw-progress ${AUTO_DELAY}ms linear forwards`, animationDelay: `-${elapsedRef.current}ms` }
                                }
                            />
                        )}
                    </button>
                ))}
            </div>

            {/* Description */}
            <p className="text-sm text-amber-700 dark:text-amber-400 font-medium mt-5 mb-6 text-center min-h-[1.25rem]">
                {steps[active].description}
            </p>

            {/* Content — all three panels share the same grid cell so height never changes */}
            <div className="grid">
                {steps.map((step, i) => (
                    <div
                        key={i}
                        style={{ gridArea: "1 / 1" }}
                        className={`h-full transition-opacity duration-300 ${
                            i === active ? "opacity-100 z-10" : "opacity-0 z-0 pointer-events-none"
                        }`}
                    >
                        {step.content}
                    </div>
                ))}
            </div>
        </div>
    );
}
