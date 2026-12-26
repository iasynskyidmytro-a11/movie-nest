import { Footer } from "@/components/footer";
import { AppPicture } from "@/components/landing/app-picture";
import { LowerPart } from "@/components/landing/lower-part";
import { PosterFan } from "@/components/landing/posters";
import { HEADING, StartLink } from "@/components/landing/shared";
import { Container } from "@/components/ui/container";
import { LANDING_IMAGES } from "@/lib/env";
import { readLandingImages } from "@/lib/landing-images";
import { FRANCHISES_WINDOWS, NEST_WINDOWS, PEOPLE_WINDOWS, TOP_WINDOWS } from "@/lib/landing-pictures";
import franchisesPicture from "@/components/landing/pictures/franchises.webp";
import franchisesSmall from "@/components/landing/pictures/franchises-small.webp";
import nestPicture from "@/components/landing/pictures/nest.webp";
import nestSmall from "@/components/landing/pictures/nest-small.webp";
import peoplePicture from "@/components/landing/pictures/people.webp";
import peopleSmall from "@/components/landing/pictures/people-small.webp";
import topPicture from "@/components/landing/pictures/top.webp";
import topSmall from "@/components/landing/pictures/top-small.webp";

const { fans, paths } = readLandingImages(LANDING_IMAGES);

const LISTS = [
    {
        name: "Planned",
        color: "text-sky-400",
        card: "border-sky-400/30 from-sky-500/25",
        title: "Never forget what you want to watch.",
        text: "Save recommendations, discoveries and upcoming titles in one place.",
        fan: fans.planned,
    },
    {
        name: "Nest",
        color: "text-emerald-400",
        card: "border-emerald-400/30 from-emerald-500/25",
        title: "Your collection. Your way.",
        text: "Keep the movies and shows that matter to you, with their stories, cast, stills and your choice of artwork.",
        fan: fans.nest,
    },
    {
        name: "Watchlist",
        color: "text-amber-400",
        card: "border-amber-400/30 from-amber-500/25",
        title: "Make tonight a movie night.",
        text: "Shortlist what you're in the mood for and let Random Pick decide what to watch.",
        fan: fans.watchlist,
    },
];

const FEATURES = [
    {
        title: "Every title has a story.",
        text: "Explore every title's story, cast, budget, stills, trailers and where to watch. Personalize your collection with your favorite posters and backdrops.",
        picture: nestPicture,
        small: nestSmall,
        alt: "The page of a film: its story, its cast and its poster",
        windows: NEST_WINDOWS,
    },
    {
        title: "Complete your favorite franchises.",
        text: "See what's in your collection, what you've planned and what's missing — all in release order.",
        picture: franchisesPicture,
        small: franchisesSmall,
        alt: "A trilogy with two of its three films in the Nest",
        windows: FRANCHISES_WINDOWS,
    },
    {
        title: "Discover the people behind the stories.",
        text: "Explore actors, directors and writers, their biographies and filmographies, with titles from your collection highlighted.",
        picture: peoplePicture,
        small: peopleSmall,
        alt: "The page of an actor: a photo, the biography and the films he is known for",
        windows: PEOPLE_WINDOWS,
    },
    {
        title: "Find your next favorite.",
        text: "Explore top movies and TV shows by year and decade, and discover what's missing from your collection.",
        picture: topPicture,
        small: topSmall,
        alt: "The ten top grossing movies of all time",
        windows: TOP_WINDOWS,
    },
];

/** The home page below its first screen. */
export default function BelowHome() {
    return (
        <>
            <LowerPart>
            <section className="pt-20">
                <Container className="px-4 sm:px-6 lg:px-8">
                    <div data-sky-clear className="grid gap-6 md:grid-cols-3">
                        {LISTS.map(({ name, color, card, title, text, fan }) => (
                            <div key={name} className={`landing-rise group overflow-hidden rounded-2xl border bg-zinc-950 bg-linear-to-b to-zinc-950 ${card}`}>
                                {fan.length > 0 && <PosterFan posters={fan} />}
                                <div className="p-6">
                                    <p className={`text-lg font-bold ${color}`}>{name}</p>
                                    <h2 className="mb-2 mt-1 text-2xl font-bold text-amber-400 text-balance lg:text-3xl">{title}</h2>
                                    <p className="text-lg text-zinc-300 text-pretty">{text}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                </Container>
            </section>

            <section className="pt-24">
                <Container className="px-4 sm:px-6 lg:px-8">
                    <div data-sky-clear className="grid gap-24">
                        {FEATURES.map(({ title, text, picture, small, alt, windows }, i) => (
                            <div
                                key={title}
                                className={`landing-rise grid items-center gap-8 lg:gap-16 ${i % 2 ? "lg:grid-cols-[1.9fr_1fr]" : "lg:grid-cols-[1fr_1.9fr]"}`}
                            >
                                <div className={i % 2 ? "lg:order-2" : ""}>
                                    <h2 className="text-[clamp(1.6rem,2.3vw,2.3rem)] font-bold leading-[1.18] text-amber-400 text-balance">{title}</h2>
                                    <p className="mt-4 text-[1.05rem] text-zinc-300 text-pretty">{text}</p>
                                </div>
                                <AppPicture picture={picture} small={small} alt={alt} windows={windows} paths={paths} />
                            </div>
                        ))}
                    </div>
                </Container>
            </section>
            </LowerPart>

            <section className="px-4 py-32 text-center">
                <div data-sky-clear>
                    <div className="mx-auto max-w-[44rem]">
                        <h2 className={`${HEADING} text-[clamp(2rem,3.4vw,3.3rem)] text-amber-400`}>Your collection starts with one title.</h2>
                        <p className="mb-8 mt-4 text-zinc-300">Free to use. No passwords. Sign in with Google or a one-time email code.</p>
                        <StartLink>Start your collection</StartLink>
                    </div>
                </div>
            </section>

            <div className="mt-auto">
                <Footer />
            </div>
        </>
    );
}
