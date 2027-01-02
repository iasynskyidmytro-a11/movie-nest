import { GuidePicture } from "@/components/guide/guide-picture";
import { Caption, GoodToKnow, Item, Items, Row, Section, SectionHead, SHOT, UNDER } from "@/components/guide/parts";
import type { GuidePictureName } from "@/lib/guide-pictures";
import { cn } from "@/lib/utils";

/**
 * A picture that fills its column. The narrow one is for a page narrower than 640px, which
 * AppShell never is.
 */
function Screen({ name, narrow, alt }: { name: GuidePictureName; narrow: GuidePictureName; alt: string }) {
    return (
        <>
            <GuidePicture name={name} className={cn(SHOT, "max-sm:hidden")} alt={alt} />
            <GuidePicture name={narrow} className={cn(SHOT, "sm:hidden")} alt={alt} />
        </>
    );
}

function Filters() {
    return (
        <Section id="filters">
            <Row
                flip
                head={<SectionHead id="filters" where="Above the list on Nest and Planned" lead="Use six filters and a search field to narrow your list." />}
                visual={
                    <>
                        <GuidePicture name="filters" className={cn(SHOT, "max-sm:hidden")} alt="The six filters above the list; the first one is open: All, Movies, Series, Watchlist, the crossed-out Watchlist and Recent, each with its count" />
                        <GuidePicture name="filters-narrow" natural className={cn(SHOT, "sm:hidden")} alt="The first filter, open: All, Movies, Series, Watchlist, the crossed-out Watchlist and Recent, each with its count" />
                        <Caption className="max-sm:hidden">The six filters with the first menu open.</Caption>
                        <Caption className="sm:hidden">The first filter menu.</Caption>
                        <Items className={cn(UNDER, "sm:grid-cols-2")}>
                            <Item title="Search">
                                Search matches titles and genres, ignores accents and treats hyphens as spaces: &quot;spider man&quot; finds &quot;Spider-Man&quot;.
                            </Item>
                            <Item title="Reset">Clears all filters and the search query. Your view is remembered until you close the tab.</Item>
                        </Items>
                    </>
                }
            >
                <Items>
                    <Item title="The first menu">
                        Show all titles, movies, series, bookmarked or unbookmarked titles, or titles added in the last 24 hours, 7 days or 30 days. Each option shows a title count.
                    </Item>
                    <Item title="Director, stars, genre, year, franchise">
                        Choose one value per filter and combine filters as needed. Long name lists initially show no results; type part of a name to find it.
                    </Item>
                    <Item title="Filters narrow each other">
                        For example, selecting a director limits the other filter options to values found in that director&apos;s titles.
                    </Item>
                </Items>
            </Row>
        </Section>
    );
}

function Details() {
    return (
        <Section id="details">
            <Row
                head={<SectionHead id="details" where="Click any title" lead="Explore the story, cast, crew, key facts and viewing options for a title." />}
                visual={
                    <>
                        <Screen name="details" narrow="details-narrow" alt="An open title: its name, tagline, facts and quick links, the overview, the cast and crew, the details, and the poster with its buttons" />
                        <Caption>Title details in Nest.</Caption>
                    </>
                }
            >
                <Items>
                    <Item title="Quick links below the title">
                        Trailer plays the trailer on the page. IMDb opens in a new tab. Top 10 shows top titles from the same year (or decade for a series). Franchise opens the film series, and More like this shows similar titles. Each link appears only when relevant information is available.
                    </Item>
                    <Item title="Cast and crew">Select a name to open that person&apos;s profile on People.</Item>
                    <Item title="Where to watch">
                        Watch via TMDB, under the poster on Nest and Planned, opens the streaming, rental and purchase options for your country. The button appears only when viewing options are available for your country.
                    </Item>
                    <Item title="On other pages">
                        Select View Details or click the poster to open the title in a dialog. Use Back to return to the previous view.
                    </Item>
                </Items>
            </Row>
        </Section>
    );
}

const FILM_STATUS = [
    ["in the Nest", "border-emerald-600 bg-emerald-600 dark:border-emerald-400 dark:bg-emerald-400"],
    ["in Planned", "border-sky-600 bg-white dark:border-sky-400 dark:bg-zinc-950"],
    ["missing", "border-slate-400 bg-white dark:border-zinc-600 dark:bg-zinc-950"],
    ["not released yet - it can only go to Planned", "border-dashed border-indigo-700 bg-white dark:border-amber-400 dark:bg-zinc-950"],
] as const;

function Franchises() {
    return (
        <Section id="franchises">
            <Row
                flip
                head={
                    <SectionHead
                        id="franchises"
                        where="Franchises in the menu, or the Franchise quick link of a movie"
                        lead="Explore film series in release order and see which films are in your collection and which are missing."
                    />
                }
                visual={
                    <>
                        <Screen name="franchise" narrow="franchise-narrow" alt="A trilogy: the progress ring In your Nest 2 of 3, and the three films on a timeline - two in the Nest, one missing with the buttons to add it" />
                        <ul aria-label="Film status" className="mt-5 flex flex-wrap gap-x-7 gap-y-[0.4rem] text-[0.9333em]">
                            {FILM_STATUS.map(([status, dot]) => (
                                <li key={status} className="flex items-center gap-[0.5em]">
                                    <span className={cn("h-[0.8125rem] w-[0.8125rem] shrink-0 rounded-full border-2", dot)} />
                                    {status}
                                </li>
                            ))}
                        </ul>
                    </>
                }
            >
                <Items>
                    <Item title="What counts">Franchises contain movies only and must have at least two released films.</Item>
                    <Item title="Progress">The progress ring shows how many released films are in your Nest, for example &quot;2 of 3&quot;.</Item>
                    <Item title="Adding the missing films">
                        Select Planned or Nest next to a missing film to add it. Films that are not released yet can only be added to Planned.
                    </Item>
                    <Item title="The list">
                        Filter by Popular, In Nest, In progress or Completed. Franchises are shown in a fixed order, with the most popular and highly rated first.
                    </Item>
                </Items>
                <GoodToKnow>
                    Only released films in Nest count toward progress. Films in Planned are marked but do not count, and neither do unreleased films.
                </GoodToKnow>
            </Row>
        </Section>
    );
}

function Top() {
    return (
        <Section id="tops">
            <Row
                head={
                    <SectionHead
                        id="tops"
                        where="Top in the menu"
                        lead="Explore the top-rated and most-voted movies and series, and the movies that earned the most, across different release periods."
                    />
                }
                visual={
                    <>
                        <div
                            role="img"
                            aria-label="The bar of the Top page - Movies or Series, the ranking, All-Time or Year, Top 10 or Top 100 - and the first two places of the ten top grossing movies"
                            className={SHOT}
                        >
                            {/* Control by control, so that the bar wraps as in the app. */}
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 bg-[#dbe4ff] px-4 py-3.5 dark:bg-[#121212]">
                                <GuidePicture name="top-type" natural />
                                <GuidePicture name="top-sort" natural />
                                <GuidePicture name="top-mode" natural />
                                <GuidePicture name="top-size" natural className="ml-auto" />
                            </div>
                            <GuidePicture name="top-wall" className="max-sm:hidden" />
                            <GuidePicture name="top-wall-narrow" className="sm:hidden" />
                        </div>
                        <Caption className="max-sm:hidden">The bar of Top, and the first two places of a Top 10.</Caption>
                        <Caption className="sm:hidden">The bar of Top, and the second place of a Top 10.</Caption>
                    </>
                }
            >
                <Items>
                    <Item title="What is ranked">
                        Browse all-time rankings, movie rankings by year (from 1950, Top Grossing from 1920), or series rankings by decade (from the 1960s).
                    </Item>
                    <Item title="Top Rated and Most Voted">
                        Top Rated goes by the TMDB rating and excludes titles with too few votes. Most Voted goes by the number of votes, whatever the rating is.
                    </Item>
                    <Item title="Top Grossing, Top Profit and Top ROI">
                        For movies only. They go by box office revenue, by revenue minus budget, and by that difference as a percentage of the budget. Marketing and the share of the cinemas are not counted, so this is not the profit of the studio.
                    </Item>
                    <Item title="Top 10 and the full list">
                        Top 10 displays a poster wall. The full list displays up to 100 all-time titles, or up to 30 of a year or decade, alongside title details. Titles already in your library are marked.
                    </Item>
                    <Item title="Sharing a list">Your ranking options are included in the URL. Copy the link to share the same ranking.</Item>
                </Items>
            </Row>
        </Section>
    );
}

function People() {
    return (
        <Section id="people">
            <Row
                flip
                head={<SectionHead id="people" where="People in the menu, or any name on a title" lead="Explore directors, actors and writers, and discover their work." />}
                visual={
                    <>
                        <Screen name="people" narrow="people-narrow" alt="The page of a director: the tabs Information and Filmography, the roles All and Director, the order Newest, Oldest, Rating and Known For, and four posters with the role under each" />
                        <Caption>A filmography sorted by Known For.</Caption>
                    </>
                }
            >
                <Items>
                    <Item title="Finding a person">
                        The page opens with Top 20 Directors and Top 20 Actors, ranked by their titles&apos; positions in the rankings. Search by name using at least two characters.
                    </Item>
                    <Item title="Information">View a biography, key facts and up to 12 titles in Known For.</Item>
                    <Item title="Filmography">
                        Browse credits with posters and roles. Filter by role, sort by Newest, Oldest, Rating or Known For, and add titles directly from their posters. Talk shows, award shows and self appearances are excluded.
                    </Item>
                </Items>
            </Row>
        </Section>
    );
}

export function Features() {
    return (
        <>
            <Filters />
            <Details />
            <Franchises />
            <Top />
            <People />
        </>
    );
}
