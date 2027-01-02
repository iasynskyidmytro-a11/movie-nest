import { ChevronDown } from "lucide-react";
import { GuidePicture } from "@/components/guide/guide-picture";
import { GoodToKnow, INK, Item, Items, Keys, Row, RULE, Section, SectionHead, SHOT, Step, Steps } from "@/components/guide/parts";
import { cn } from "@/lib/utils";

function Personalization() {
    return (
        <Section id="personalization">
            <Row
                head={
                    <SectionHead
                        id="personalization"
                        where="An open title on Nest and Planned"
                        lead="Customize the poster and background of each title. Your choices are private."
                    />
                }
                visual={
                    <>
                        <GuidePicture name="frames" className={cn(SHOT, "max-sm:hidden")} alt="Title details over a film frame, with background controls: disable background, previous, 2 of 4, next, hide details, pin and restore" />
                        <GuidePicture name="frames-narrow" natural className={cn(SHOT, "sm:hidden")} alt="Background controls beside a title: disable background, previous, 2 of 4, next, hide details, pin and restore" />
                        <Steps className="mt-6">
                            <Step number={1} title="Browse the frames">Use the arrows to preview frames as the page background.</Step>
                            <Step number={2} title="Pin your favorite">Select the pin to save the current frame as your background.</Step>
                            <Step number={3} title="Return to the saved background">Use the return arrow to cancel the preview and restore the saved background.</Step>
                        </Steps>
                    </>
                }
            >
                <Items>
                    <Item title="Poster">
                        Click the poster in the title details to choose a different image. Browse by language or choose a text-free poster. Select Reset to default to restore the original.
                    </Item>
                    <Item title="A clear view">
                        Use the eye icon in the background controls to hide the details and view the full frame. The first button disables the background for this title.
                    </Item>
                    <Item title="Theme and animations">
                        Use the sun icon in the header to switch themes and the lightning icon to toggle animations. Both preferences are saved in your browser.
                    </Item>
                </Items>
                <GoodToKnow>
                    Browsing frames only previews them. Unless you select the pin, opening another title or reloading the page restores the saved background.
                </GoodToKnow>
            </Row>
        </Section>
    );
}

const UP_DOWN = ["↑", "↓"];
const KEYS_LEFT = [
    { name: "Nest, Planned, full list of Top", keys: [[UP_DOWN, "Open the previous or next title"]] },
    {
        name: "Edit Watchlist, Move multiple",
        keys: [
            [UP_DOWN, "Move focus through the list"],
            [["Enter"], "Check or uncheck the focused row"],
            [["Esc"], "Exit without saving"],
        ],
    },
    { name: "Search, page number", keys: [[["Enter"], "Run the search or go to the entered page number"]] },
] as const;
const KEYS_RIGHT = [
    {
        name: "Franchises",
        keys: [
            [UP_DOWN, "Select the previous or next franchise"],
            [["PageUp", "PageDown"], "Move one page up or down"],
            [["Home", "End"], "Select the first or last franchise"],
        ],
    },
    { name: "Frames gallery", keys: [[["←", "→"], "View the previous or next frame"]] },
    { name: "Dialogs and notifications", keys: [[["Esc"], "Close the dialog, or dismiss a notification if no dialog is open"]] },
] as const;

const COLUMNS = "grid grid-cols-[minmax(0,1fr)] items-start gap-x-12 gap-y-[1.4rem] sm:grid-cols-2";

function Keyboard() {
    return (
        <Section id="keyboard">
            <Row
                head={<SectionHead id="keyboard" lead="Arrow-key shortcuts are disabled while you type in a field." />}
                visual={
                    <div className={COLUMNS}>
                        <Keys places={KEYS_LEFT} />
                        <Keys places={KEYS_RIGHT} />
                    </div>
                }
            />
        </Section>
    );
}

function Account() {
    return (
        <Section id="account">
            <Row
                head={<SectionHead id="account" where="Your name in the header" />}
                visual={
                    <div className={COLUMNS}>
                        <Item title="Signing in">
                            Sign in with Google or by email. The email contains a 6-digit code and a sign-in link. You can use either to sign in. No password is required.
                        </Item>
                        <Item title="Signed-in devices">
                            Settings shows your active browser sessions. Sign out of any session or all sessions at once.
                        </Item>
                        <Item title="Nickname">Set the name displayed in the header in Settings.</Item>
                        <Item title="Deleting the account">
                            Request account deletion in Settings, then follow the link in the confirmation email to confirm deletion. The link is valid for 30 minutes. Your Nest, Planned and Watchlist are permanently deleted.
                        </Item>
                    </div>
                }
            />
        </Section>
    );
}

const QUESTIONS = [
    ["A title I added is not in the list", "The title may be in the other list or hidden by a filter. Select Reset above the list and check both Nest and Planned."],
    ["Random Pick is greyed out", "No eligible titles match your current view. In Watchlist mode, no matching titles are bookmarked. Switch to Filtered List or broaden your filters."],
    ["Can I undo a delete?", "No. Add the title again."],
    ["Trending looks out of date", "Refresh trending titles using Update on Search. You can do this at most once every 12 hours."],
    [
        "A title has no Trailer, no Franchise quick link or no Watch via TMDB button",
        "These options appear only when a trailer, a franchise with at least two released films, or a viewing option in your country is available, respectively.",
    ],
    [
        "Where does the information come from?",
        "Title and people information, images and ratings come from TMDB. Viewing availability is provided by JustWatch through TMDB.",
    ],
] as const;

function Faq() {
    return (
        <Section id="faq">
            <Row
                head={<SectionHead id="faq" />}
                visual={
                    <div className={cn("divide-y border-y", RULE, "divide-indigo-200/90 dark:divide-zinc-700/55")}>
                        {QUESTIONS.map(([question, answer]) => (
                            <details key={question} className="group">
                                <summary className={cn("flex cursor-pointer list-none items-center justify-between gap-4 py-[0.85em] font-semibold hover:text-indigo-700 dark:hover:text-amber-400 [&::-webkit-details-marker]:hidden", INK)}>
                                    {question}
                                    <ChevronDown className="h-4 w-4 shrink-0 text-[#596273] group-open:rotate-180 dark:text-[#9494a0]" />
                                </summary>
                                <p className="-mt-[0.1em] mb-[1em]">{answer}</p>
                            </details>
                        ))}
                    </div>
                }
            />
        </Section>
    );
}

export function Reference() {
    return (
        <>
            <Personalization />
            <Keyboard />
            <Account />
            <Faq />
        </>
    );
}
