import type { CSSProperties, ReactNode } from "react";
import { Undo2 } from "lucide-react";
import { GuideFan, GuidePicture } from "@/components/guide/guide-picture";
import { Caption, Choice, GoodToKnow, InlineLabel, INK, Item, Items, PartHead, Row, RULE, Section, SectionHead, SHOT, Step, Steps, UNDER } from "@/components/guide/parts";
import { cn } from "@/lib/utils";

const LISTS = [
    {
        list: "planned",
        name: "Planned",
        color: "text-sky-700 [--tint:var(--color-sky-700)] dark:text-sky-400 dark:[--tint:var(--color-sky-400)]",
        what: "Titles you want to watch.",
        text: "Save recommendations, new discoveries and upcoming releases here until you watch them.",
    },
    {
        list: "nest",
        name: "Nest",
        color: "text-emerald-700 [--tint:var(--color-emerald-700)] dark:text-emerald-400 dark:[--tint:var(--color-emerald-400)]",
        what: "Titles you choose to keep in your personal collection.",
        text: "Only titles in this list count toward franchise progress.",
    },
    {
        list: "watchlist",
        name: "Watchlist",
        color: "text-indigo-700 [--tint:var(--color-indigo-700)] dark:text-amber-400 dark:[--tint:var(--color-amber-400)]",
        what: "What to watch next.",
        text: "Bookmark titles in either list to create a shortlist for Random Pick. In Nest, it marks what to watch from your collection; in Planned, what to watch next.",
    },
] as const;

function Collection() {
    return (
        <Section id="collection">
            <SectionHead id="collection" lead="Every title you add belongs to one of two lists. Use bookmarks to mark what you want to watch next." />

            <div className="mt-7 grid gap-6 md:grid-cols-3">
                {LISTS.map(({ list, name, color, what, text }) => (
                    <article key={list} className={cn("guide-card overflow-hidden rounded-2xl border", color)}>
                        <GuideFan list={list} />
                        <div className="px-6 pb-6 pt-5">
                            <h3 className="text-xl font-bold leading-[1.3]">{name}</h3>
                            <p className={cn("mt-[0.15rem] font-[650]", INK)}>{what}</p>
                            <p className="mt-[0.35rem] text-gray-700 dark:text-zinc-300">{text}</p>
                        </div>
                    </article>
                ))}
            </div>

            <div className="mt-8 grid gap-x-6 gap-y-[1.3em] md:grid-cols-3">
                <Item title="Moving titles" className="md:px-6">
                    Use Move to Nest or Move to Planned below the poster in the title details. You can undo the move.
                </Item>
                <Item title="Multiple titles" className="md:px-6">
                    Use Move multiple next to the list search field to move several titles at once. Once confirmed, a bulk move cannot be undone.
                </Item>
                <Item title="Deleting titles" className="md:px-6">
                    The red Delete button below the poster asks for confirmation. Deleted titles cannot be restored, but you can add them again.
                </Item>
            </div>

            <GoodToKnow>
                The Watchlist is not a third list. Bookmarking a title does not move it. Moving a title between Nest and Planned does not remove its bookmark.
            </GoodToKnow>
        </Section>
    );
}

/** The message after a title was added, drawn: a picture could not change its width with the window. */
function AddedMessage() {
    return (
        <div aria-hidden="true" className="flex w-fit max-w-full items-center justify-between gap-3.5 rounded-md border border-indigo-300 bg-indigo-100 py-[0.7rem] pl-4 pr-[0.8rem] text-sm leading-[1.35] text-black shadow-[0_10px_15px_-3px_rgb(0_0_0/0.3)] dark:border-yellow-300 dark:bg-yellow-300">
            <span>
                <b className="block font-semibold">Added to Nest!</b>
                Psycho has been added to your nest
            </span>
            <span className="inline-flex shrink-0 items-center gap-[0.3rem] rounded-md bg-indigo-700 px-[0.7rem] py-[0.35rem] font-semibold text-white dark:bg-black dark:text-yellow-300">
                <Undo2 className="h-[0.9375rem] w-[0.9375rem]" />
                Undo
            </span>
        </div>
    );
}

function Adding() {
    return (
        <Section id="adding">
            <Row
                head={<SectionHead id="adding" where="Search, Top, Franchises, People" lead="Add titles directly from their posters." />}
                visual={
                    <>
                        <GuidePicture name="adding" className={cn(SHOT, "max-sm:hidden")} alt="Four filmography posters; the second displays the buttons Nest, Planned and Details" />
                        <GuidePicture name="adding-narrow" natural className={cn(SHOT, "sm:hidden")} alt="A poster displaying the buttons Nest, Planned and Details over it" />
                        <Caption className="max-sm:hidden">A filmography with the actions visible on one poster.</Caption>
                        <Caption className="sm:hidden">Available actions on a poster.</Caption>
                        <Items className={cn(UNDER, "items-center sm:grid-cols-2")}>
                            <AddedMessage />
                            <Item title="Undo">After adding or moving a single title, you have 8 seconds to select Undo in the notification.</Item>
                        </Items>
                    </>
                }
            >
                <Items>
                    <Item title="From any poster">
                        Hover over a poster or tap it. Choose Nest to keep the title in your collection, or Planned to save it for later. Select Details to view it without adding it.
                    </Item>
                    <Item title="Already in your library">
                        The <InlineLabel list="nest">In Nest</InlineLabel> and <InlineLabel list="planned">Planned</InlineLabel> labels identify titles already in your library, wherever they appear.
                    </Item>
                    <Item title="Finding a title">
                        Use Search to find movies and series by title. Include the year to distinguish titles with the same name. Before you search, the page shows this week&apos;s trending titles. Select Update to refresh the list.
                    </Item>
                </Items>
            </Row>
        </Section>
    );
}

/**
 * The bar above a list, control by control, so that it wraps as in the app: for a page
 * narrower than 640px, which AppShell never is.
 */
function PickBar() {
    return (
        <div
            role="img"
            aria-label="The bar above the list: six filters, the switch Watchlist / Filtered List and the button Random Pick"
            className={cn(SHOT, "flex flex-wrap items-center gap-x-3 gap-y-2.5 bg-[#dbe4ff] px-4 py-3.5 sm:hidden dark:bg-[#121212]")}
            // A little smaller than in the app: two filters have to fit beside each other.
            style={{ "--controls": 0.94 } as CSSProperties}
        >
            {(["bar-1", "bar-2", "bar-3", "bar-4", "bar-5", "bar-6"] as const).map((name) => (
                <GuidePicture key={name} name={name} natural />
            ))}
            <GuidePicture name="bar-pick" natural className="ml-auto" />
        </div>
    );
}

/** One of the two ways to pick. Its lines share the rows of the other way: each stands beside the one that answers the same question. */
function Way({ title, facts, children }: { title: string; facts: readonly string[]; children: ReactNode }) {
    return (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] sm:row-span-5 sm:grid-rows-subgrid">
            <h4 className={cn("mb-[0.35em] font-[650] leading-[1.45]", INK)}>{title}</h4>
            {facts.map((fact) => (
                <p key={fact} className={cn("border-t py-[0.55em]", RULE)}>{fact}</p>
            ))}
            <div className={cn("border-t pt-[0.9em]", RULE)}>{children}</div>
        </div>
    );
}

// One scenario: set titles aside, let Random Pick choose, and what the lists look like then.
function Watchlist() {
    return (
        <Section id="watchlist">
            <Row
                textFirst
                head={
                    <SectionHead
                        id="watchlist"
                        where="Nest and Planned: under the poster and above the list"
                        lead="Build a shortlist as you browse, then let Random Pick help you decide what to watch."
                    />
                }
                visual={
                    <>
                        <GuidePicture name="pick" className={cn(SHOT, "max-sm:hidden")} alt="The controls above the list: filters, the mode switch Watchlist / Filtered List and the button Random Pick, with the selected title below" />
                        <PickBar />

                        <div className="mt-8">
                            <PartHead when="Then" title="Let Random Pick choose" />
                            <Steps>
                                <Step number={1} title="Narrow the list" level="h4">
                                    Random Pick uses all titles matching your current filters and search, not just those on the current page.
                                </Step>
                                <Step number={2} title="Choose a mode" level="h4">
                                    <Choice>Watchlist</Choice> selects from matching bookmarked titles. <Choice>Filtered List</Choice> selects from all matching titles. Your mode is remembered until you close the tab.
                                </Step>
                                <Step number={3} title="Press Random Pick" level="h4">
                                    The selected title opens. If animations are enabled, a short cinematic animation plays first. Click to skip it.
                                </Step>
                            </Steps>
                        </div>

                        <div className="mt-8">
                            <PartHead when="Afterwards" title="What happens after a pick" />
                            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-7 sm:grid-cols-2 sm:grid-rows-[repeat(5,auto)] sm:gap-y-0">
                                <Way
                                    title="Picked from the Watchlist"
                                    facts={[
                                        "The selected title is removed from the Watchlist but stays in its original list.",
                                        "It cannot be picked again in this mode unless you bookmark it using Add to Watchlist below the poster.",
                                        "Each pick removes a title from the shortlist. The button is disabled when no matching titles are bookmarked.",
                                    ]}
                                >
                                    <GuidePicture name="after-watchlist" natural className={SHOT} alt="The button Add to Watchlist: the bookmark is off" />
                                    <Caption className="mt-2">Bookmark removed.</Caption>
                                </Way>
                                <Way
                                    title="Picked from the Filtered List"
                                    facts={[
                                        "Bookmarks remain unchanged.",
                                        "Titles are not repeated until every matching title has been picked.",
                                        "Changing a filter or search query, or reloading the page, starts a new round.",
                                    ]}
                                >
                                    <GuidePicture name="after-filtered" natural className={SHOT} alt="The button In Watchlist: the bookmark is on" />
                                    <Caption className="mt-2">Bookmark unchanged.</Caption>
                                </Way>
                            </div>
                        </div>
                    </>
                }
            >
                <PartHead when="First" title="Build the Watchlist" />
                <Items>
                    <Item title="One title at a time" level="h4">
                        Use the first button below the poster in the title details. It shows In Watchlist when bookmarked and Add to Watchlist otherwise.
                    </Item>
                    <Item title="Many at once" level="h4">
                        Select Edit Watchlist next to the list search field to edit bookmarks in bulk. Check or uncheck titles, or use Select all and Remove all for all matching titles. Select Save to apply your changes, or press Esc to discard them.
                    </Item>
                    <Item title="Viewing your Watchlist" level="h4">
                        Select Watchlist in the first filter above the list to see bookmarked titles. The crossed-out <del>Watchlist</del> option shows unbookmarked titles. Both options show a title count.
                    </Item>
                    <Item title="Nest and Planned" level="h4">
                        Each list has its own Watchlist and Random Pick. Titles keep their bookmarks when moved between lists.
                    </Item>
                </Items>
                <GoodToKnow>
                    Newly added titles are bookmarked automatically. Remove bookmarks from titles you do not want included in Watchlist picks.
                </GoodToKnow>
            </Row>
        </Section>
    );
}

export function GettingStarted() {
    return (
        <>
            <Collection />
            <Adding />
            <Watchlist />
        </>
    );
}
