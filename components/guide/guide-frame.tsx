"use client";

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { GUIDE_GROUPS, GUIDE_SECTIONS, guideSectionTitle, type GuideSectionId } from "@/components/guide/sections";
import { Container } from "@/components/ui/container";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAnimation } from "@/contexts/animation-context";
import { cn } from "@/lib/utils";

// The light theme needs the background: indigo on its own is as dark as the grey of the other items.
const CURRENT = "bg-indigo-300/60 font-semibold text-indigo-800 dark:text-amber-400";
const HOVER = "hover:bg-white/65 hover:text-indigo-700 dark:hover:bg-transparent dark:hover:text-amber-400";
/** The way to a section is over by then, should the browser not say when it ends. */
const JUMP_MS = 1000;

const isSection = (id: string): id is GuideSectionId => GUIDE_SECTIONS.some((section) => section.id === id);

/** The section under the bar of the contents. */
function sectionOnScreen(scroller: HTMLElement, barHeight: number): GuideSectionId {
    const line = scroller.getBoundingClientRect().top + barHeight + 96;
    let found: GuideSectionId = GUIDE_SECTIONS[0].id;
    for (const { id } of GUIDE_SECTIONS) {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        if (top === undefined || top > line) break;
        found = id;
    }
    // The last ones are too short to reach the bar.
    const atEnd = scroller.scrollTop > 0 && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4;
    return atEnd ? GUIDE_SECTIONS[GUIDE_SECTIONS.length - 1].id : found;
}

/** `onChoose` is not called for a click that opens the section in another tab. */
function ContentsLink({ id, isCurrent, onChoose, className, children }: {
    id: string;
    isCurrent?: boolean;
    onChoose: (id: string) => void;
    className: string;
    children: ReactNode;
}) {
    return (
        <Link href={`#${id}`} scroll={false} onNavigate={() => onChoose(id)} aria-current={isCurrent || undefined} className={className}>
            {children}
        </Link>
    );
}

/** What scrolls on the page of the guide, and the bar of its contents, which stays at the top. */
export function GuideFrame({ children }: { children: ReactNode }) {
    const { animationsEnabled } = useAnimation();
    const scrollerRef = useRef<HTMLDivElement>(null);
    const barRef = useRef<HTMLElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    /** What was chosen in the list of a narrow window, until that is closed. */
    const chosen = useRef<string>(null);
    const [current, setCurrent] = useState<GuideSectionId>(GUIDE_SECTIONS[0].id);
    const [open, setOpen] = useState(false);
    // Until then the section that was asked for is the open one: neither those that the page
    // passes on its way, nor the last one, when the page ends before the section reaches the bar.
    const jumpEnds = useRef(0);

    /** An empty `id` is the start of the page. */
    function show(id: string, behavior: ScrollBehavior) {
        if (id && !isSection(id)) return;
        jumpEnds.current = Date.now() + JUMP_MS;
        setCurrent(isSection(id) ? id : GUIDE_SECTIONS[0].id);
        if (id) document.getElementById(id)?.scrollIntoView({ behavior });
        else scrollerRef.current?.scrollTo({ top: 0, behavior });
    }
    /** What was chosen in the contents. As after a plain link, Tab and a screen reader go on from the section. */
    const goTo = (id: string) => {
        // The focus goes first: a smooth way that has begun would end there.
        document.getElementById(`${id}-title`)?.focus({ preventScroll: true });
        const isMotionWelcome = animationsEnabled && window.matchMedia("(prefers-reduced-motion: no-preference)").matches;
        show(id, isMotionWelcome ? "smooth" : "instant");
    };

    function follow() {
        if (!scrollerRef.current || Date.now() < jumpEnds.current) return;
        setCurrent(sectionOnScreen(scrollerRef.current, barRef.current?.offsetHeight ?? 0));
    }

    // The way Back and Forward: a browser finds the place in the window again, but not in a part
    // of the page that scrolls. At once, also for an address that is opened: Edge is then on its
    // own way to the section, and two smooth ways add up and end somewhere else.
    const goToAddress = useEffectEvent(() => show(window.location.hash.slice(1), "instant"));
    useEffect(() => {
        if (window.location.hash) goToAddress();
        const onHashChange = () => goToAddress();
        window.addEventListener("hashchange", onHashChange);
        return () => window.removeEventListener("hashchange", onHashChange);
    }, []);

    // In a window that is not wide enough for all of them the line of the sections scrolls.
    useEffect(() => {
        const list = listRef.current;
        const link = list?.querySelector<HTMLElement>('[aria-current="true"]');
        if (!list || !link || list.scrollWidth <= list.clientWidth) return;
        const outer = list.getBoundingClientRect();
        const inner = link.getBoundingClientRect();
        if (inner.left < outer.left) list.scrollLeft -= outer.left - inner.left + 24;
        else if (inner.right > outer.right) list.scrollLeft += inner.right - outer.right + 24;
    }, [current]);

    function chooseInList(id: string) {
        chosen.current = id;
        setOpen(false);
    }

    return (
        <div ref={scrollerRef} onScroll={follow} onScrollEnd={() => { jumpEnds.current = 0; }} className="guide-scroller relative h-full overflow-x-hidden overflow-y-auto">
            <nav
                ref={barRef}
                aria-label="Guide contents"
                className="sticky top-0 z-20 border-b border-indigo-200/90 bg-[#dbe4ff]/86 backdrop-blur-[10px] dark:border-zinc-700/55 dark:bg-[#121212]/86"
            >
                <Container className="px-4 sm:px-6 lg:px-8">
                    <Popover open={open} onOpenChange={setOpen}>
                        <PopoverAnchor asChild>
                            <div className="flex h-12 items-center">
                                {/* A wide window: all sections in one line, the groups set apart. */}
                                <div ref={listRef} className="hidden h-full min-w-0 flex-1 items-center overflow-x-auto pl-[1.6rem] [scrollbar-width:none] min-[1100px]:flex">
                                    {GUIDE_GROUPS.map((group, i) => (
                                        <ul
                                            key={group.name}
                                            aria-label={group.name}
                                            className={cn("flex items-center", i > 0 && "ml-2.5 border-l border-indigo-200/90 pl-2.5 dark:border-zinc-700/55")}
                                        >
                                            {group.sections.map(({ id, title }) => (
                                                <li key={id}>
                                                    <ContentsLink
                                                        id={id}
                                                        isCurrent={id === current}
                                                        onChoose={goTo}
                                                        className={cn(
                                                            "relative flex h-12 items-center whitespace-nowrap px-[0.7rem] text-sm font-medium transition-colors",
                                                            id === current
                                                                ? cn("after:absolute after:inset-x-[0.7rem] after:bottom-0 after:h-0.5 after:rounded-full after:bg-current dark:bg-transparent", CURRENT)
                                                                : cn("text-gray-600 dark:text-zinc-400", HOVER),
                                                        )}
                                                    >
                                                        {title}
                                                    </ContentsLink>
                                                </li>
                                            ))}
                                        </ul>
                                    ))}
                                </div>

                                {/* A narrow one: the name of the section on the screen, which opens the list. */}
                                <PopoverTrigger className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 text-left text-gray-600 min-[1100px]:hidden dark:text-zinc-400">
                                    <span className="truncate">{guideSectionTitle(current)}</span>
                                    <ChevronDown className={cn("h-[1.125rem] w-[1.125rem] shrink-0", open && "rotate-180")} />
                                </PopoverTrigger>
                            </div>
                        </PopoverAnchor>
                        <PopoverContent
                            align="start"
                            sideOffset={8}
                            style={{ animation: "none" }}
                            onCloseAutoFocus={(event) => {
                                if (!chosen.current) return;
                                event.preventDefault();
                                goTo(chosen.current);
                                chosen.current = null;
                            }}
                            className="max-h-[min(70vh,44rem)] w-(--radix-popover-trigger-width) overflow-y-auto rounded-xl border-indigo-200 bg-[#dbe4ff] px-3 pb-3 pt-2 shadow-[0_20px_25px_-5px_rgb(0_0_0/0.3)] min-[1100px]:hidden dark:border-zinc-700/70 dark:bg-[#121212]"
                        >
                            {GUIDE_GROUPS.map((group) => (
                                <div key={group.name}>
                                    <p className="mb-1 ml-2.5 mt-3 text-[0.6875rem] font-bold uppercase leading-4 tracking-[0.08em] text-[#596273] dark:text-[#9494a0]">{group.name}</p>
                                    <ul>
                                        {group.sections.map(({ id, title }) => (
                                            <li key={id}>
                                                <ContentsLink
                                                    id={id}
                                                    isCurrent={id === current}
                                                    onChoose={chooseInList}
                                                    className={cn(
                                                        "relative flex items-center rounded-md px-3 py-[0.45rem] font-medium text-gray-900 transition-colors dark:text-white",
                                                        id === current
                                                            ? cn("before:absolute before:inset-y-[0.3rem] before:left-0 before:w-[3px] before:rounded-full before:bg-current dark:bg-zinc-700/55", CURRENT)
                                                            : HOVER,
                                                    )}
                                                >
                                                    {title}
                                                </ContentsLink>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ))}
                        </PopoverContent>
                    </Popover>
                </Container>
                {open && <div aria-hidden="true" className="absolute inset-x-0 top-full h-screen bg-black/45 min-[1100px]:hidden" />}
            </nav>
            <Container className="px-4 pb-12 sm:px-6 lg:px-8">{children}</Container>
        </div>
    );
}
