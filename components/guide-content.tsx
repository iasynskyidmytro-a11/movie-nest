"use client";

import { Container } from "@/components/ui/container";
import {
    BookOpen,
    Library,
    Heart,
    Bookmark,
    BookmarkCheck,
    Shuffle,
    Search,
    ArrowRight,
    Info,
    Play,
    ChevronDown,
} from "lucide-react";
import { useState } from "react";

interface SectionProps {
    icon: React.ReactNode;
    title: string;
    question: string;
    accent: string;
    children: React.ReactNode;
}

function Section({ icon, title, question, accent, children }: SectionProps) {
    const [open, setOpen] = useState(false);

    return (
        <div className="bg-white dark:bg-[#1A1A1A] border border-gray-200 dark:border-white/10 rounded-2xl overflow-hidden">
            <button
                onClick={() => setOpen(!open)}
                className="w-full flex items-center justify-between gap-3 p-5 text-left hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
            >
                <div className="flex items-center gap-3">
                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${accent}`}>
                        {icon}
                    </div>
                    <div>
                        <p className="text-xs text-gray-400 dark:text-zinc-500 mb-0.5">{title}</p>
                        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{question}</h2>
                    </div>
                </div>
                <ChevronDown
                    className={`w-4 h-4 text-gray-400 dark:text-zinc-500 shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
                />
            </button>

            {open && (
                <div className="px-5 pb-5 text-sm text-gray-600 dark:text-zinc-400 leading-relaxed space-y-2 border-t border-gray-100 dark:border-white/5 pt-4">
                    {children}
                </div>
            )}
        </div>
    );
}

function Tag({ children }: { children: React.ReactNode }) {
    return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-zinc-800 text-indigo-700 dark:text-amber-400 text-xs font-medium">
            {children}
        </span>
    );
}

function Flow({ steps }: { steps: string[] }) {
    return (
        <div className="flex flex-wrap items-center gap-2 mt-2">
            {steps.map((step, i) => (
                <span key={i} className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-zinc-800 text-indigo-800 dark:text-zinc-200 text-xs font-medium border border-indigo-200 dark:border-zinc-700">
                        {step}
                    </span>
                    {i < steps.length - 1 && (
                        <ArrowRight className="w-3.5 h-3.5 text-gray-400 dark:text-zinc-600 shrink-0" />
                    )}
                </span>
            ))}
        </div>
    );
}

export function GuideContent() {
    return (
        <div className="flex flex-col h-full overflow-hidden">
            <Container className="px-4 sm:px-6 lg:px-8 pt-4 pb-10 flex flex-col flex-1 min-h-0">

                {/* Header — no background, stays above scroll */}
                <div className="flex flex-col items-center mb-8 shrink-0">
                    <div className="flex items-center gap-3 mb-2">
                        <BookOpen className="w-8 h-8 text-indigo-700 dark:text-amber-400" />
                        <h1 className="text-3xl font-bold text-gray-900 dark:text-white">How it works</h1>
                    </div>
                    <p className="text-gray-500 dark:text-zinc-400 text-sm text-center max-w-lg">
                        Click a question to expand the answer
                    </p>
                </div>

                {/* Scrollable list — single column */}
                <div className="flex-1 overflow-y-auto min-h-0 space-y-3 pr-3 scrollbar-gutter-stable">

                    <Section
                        icon={<Library className="w-5 h-5 text-indigo-700 dark:text-amber-400" />}
                        title="Nest"
                        question="What is the Nest and what goes in it?"
                        accent="bg-indigo-100 dark:bg-zinc-800"
                    >
                        <p>
                            <Tag>Nest</Tag> is your main movie and series library - films you already own,
                            have watched, or keep for rewatching. Think of it as a personal home shelf.
                        </p>
                        <p>
                            Every item you add goes into the Nest by default. From here you can
                            filter by type, director, genre, year, or rating - and get a quick
                            overview of what you have.
                        </p>
                    </Section>

                    <Section
                        icon={<Heart className="w-5 h-5 text-rose-500 dark:text-rose-400" />}
                        title="Planned"
                        question="How do I track films I want to watch?"
                        accent="bg-rose-50 dark:bg-zinc-800"
                    >
                        <p>
                            <Tag>Planned</Tag> holds films and series you haven&apos;t watched yet but
                            want to - potential candidates for your Nest collection.
                        </p>
                        <p>
                            Found something interesting on Search? Add it to Planned first.
                            When you finally watch it, move it to Nest with one click.
                        </p>
                        <Flow steps={["Search", "Planned", "Watch it", "Move to Nest"]} />
                    </Section>

                    <Section
                        icon={<Bookmark className="w-5 h-5 text-sky-600 dark:text-sky-400" />}
                        title="Watchlist"
                        question="What's the difference between Watchlist and Planned?"
                        accent="bg-sky-50 dark:bg-zinc-800"
                    >
                        <p>
                            The <Tag>Watchlist</Tag> flag works differently in each context:
                        </p>
                        <ul className="space-y-2 mt-1">
                            <li className="flex gap-2">
                                <BookmarkCheck className="w-4 h-4 text-indigo-600 dark:text-amber-400 mt-0.5 shrink-0" />
                                <span>
                                    <strong className="text-gray-800 dark:text-zinc-200">In Nest</strong> - marks a film
                                    you want to <em>rewatch</em>. Items tagged this way appear under
                                    the <Tag>Watchlist</Tag> filter and are eligible for the random picker.
                                </span>
                            </li>
                            <li className="flex gap-2">
                                <BookmarkCheck className="w-4 h-4 text-rose-500 dark:text-rose-400 mt-0.5 shrink-0" />
                                <span>
                                    <strong className="text-gray-800 dark:text-zinc-200">In Planned</strong> - marks films
                                    you&apos;re actively planning to watch soon. Also available for random pick.
                                </span>
                            </li>
                        </ul>
                        <p className="mt-1 text-xs text-gray-400 dark:text-zinc-500">
                            Items not in Watchlist appear under the <Tag>Watched</Tag> filter - still
                            in your collection, just not queued.
                        </p>
                    </Section>

                    <Section
                        icon={<Shuffle className="w-5 h-5 text-violet-600 dark:text-violet-400" />}
                        title="Random Pick"
                        question="How does the Random Pick button work?"
                        accent="bg-violet-50 dark:bg-zinc-800"
                    >
                        <p>
                            Can&apos;t decide what to watch tonight? Hit <Tag>Random Pick</Tag> and
                            the app picks one title at random from your currently visible list.
                            The picker always respects <em>all</em> active filters - type, director,
                            actor, genre, and year - so it only considers what you actually see on screen.
                        </p>
                        <p className="mt-1">
                            Next to the button is a small <Tag>Watchlist</Tag> / <Tag>Filtered</Tag> toggle
                            that controls the source pool:
                        </p>
                        <ul className="space-y-2 mt-1">
                            <li className="flex gap-2">
                                <Bookmark className="w-4 h-4 text-sky-600 dark:text-sky-400 mt-0.5 shrink-0" />
                                <span>
                                    <strong className="text-gray-800 dark:text-zinc-200">Watchlist</strong> - picks only
                                    from filtered items that are also in your Watchlist. After the pick,
                                    the title is automatically removed from Watchlist so it won&apos;t
                                    come up again until you re-add it.
                                </span>
                            </li>
                            <li className="flex gap-2">
                                <Library className="w-4 h-4 text-indigo-600 dark:text-amber-400 mt-0.5 shrink-0" />
                                <span>
                                    <strong className="text-gray-800 dark:text-zinc-200">Filtered</strong> - picks from
                                    the entire filtered list regardless of Watchlist status. Nothing is
                                    removed or modified - the title is simply highlighted for you.
                                </span>
                            </li>
                        </ul>
                        <p className="mt-1 text-xs text-gray-400 dark:text-zinc-500">
                            The button is disabled automatically when the selected mode has no eligible
                            items in the current filtered view.
                        </p>
                    </Section>

                    <Section
                        icon={<Search className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />}
                        title="Search"
                        question="How do I find new films to add?"
                        accent="bg-emerald-50 dark:bg-zinc-800"
                    >
                        <p>
                            <Tag>Search</Tag> lets you query the TMDB database by title and
                            optional release year. Results show poster, rating, director, and cast
                            at a glance.
                        </p>
                        <p>
                            From each result you can add directly to <Tag>Nest</Tag> or to{" "}
                            <Tag>Planned</Tag>. Items already in your collection are shown as
                            such so you never add duplicates.
                        </p>
                    </Section>

                    <Section
                        icon={<Info className="w-5 h-5 text-indigo-500 dark:text-indigo-400" />}
                        title="Title details"
                        question="What information is shown in the detail panel?"
                        accent="bg-indigo-50 dark:bg-zinc-800"
                    >
                        <p>
                            Clicking a title opens the detail panel on the right. It pulls rich
                            metadata from TMDB and displays it in one place:
                        </p>
                        <ul className="space-y-1.5 mt-1">
                            <li><Tag>Tagline</Tag> - the original marketing line for the film, shown in italics under the title.</li>
                            <li><Tag>Director / Writer / Stars</Tag> - crew and top cast from TMDB credits.</li>
                            <li><Tag>Rating · Year · Country · Genre</Tag> - core metadata at a glance.</li>
                            <li><Tag>Production</Tag> - the production companies behind the title.</li>
                            <li><Tag>Budget · Revenue</Tag> - financial figures for movies, formatted as $150M / $1.2B.</li>
                            <li><Tag>Seasons · Episodes · Ep. Runtime</Tag> - for TV series, shown in a single row.</li>
                        </ul>
                        <p className="mt-1 text-xs text-gray-400 dark:text-zinc-500">
                            Fields that have no data for a given title are hidden automatically - the layout adapts to what is available.
                        </p>
                    </Section>

                    <Section
                        icon={<Play className="w-5 h-5 text-orange-500 dark:text-orange-400" />}
                        title="Watch Trailer"
                        question="Can I watch a trailer without leaving the site?"
                        accent="bg-orange-50 dark:bg-zinc-800"
                    >
                        <p>
                            If a title has a trailer available, a <Tag>Watch Trailer</Tag> button
                            appears above the poster in the detail panel.
                        </p>
                        <p>
                            The trailer plays directly on the site in a pop-up player - no redirect
                            to YouTube. If no trailer exists for a title, the button is not shown.
                        </p>
                        <p className="text-xs text-gray-400 dark:text-zinc-500">
                            Trailer data is sourced from TMDB and stored alongside the film metadata.
                        </p>
                    </Section>

                    <Section
                        icon={<Info className="w-5 h-5 text-gray-500 dark:text-zinc-400" />}
                        title="Filters"
                        question="How do filters work across the collection?"
                        accent="bg-gray-100 dark:bg-zinc-800"
                    >
                        <p>
                            Both Nest and Planned share the same set of filters: type (movie / series),
                            watchlist status, director/writer, starring actor, genre, and year.
                        </p>
                        <p>
                            Filters are faceted - selecting a director automatically trims the genre
                            and actor lists to only what appears in their films. Clearing any filter
                            restores the full options.
                        </p>
                        <p>
                            The <Tag>Reset all</Tag> button in the toolbar clears everything at once
                            and returns you to the full collection view.
                        </p>
                    </Section>

                </div>
            </Container>
        </div>
    );
}
