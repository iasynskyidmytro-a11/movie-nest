import type { ReactNode } from "react";
import { Check, MapPin } from "lucide-react";
import { guideSectionTitle, type GuideSectionId } from "@/components/guide/sections";
import { cn } from "@/lib/utils";

// The building blocks of the guide. The sizes are those of the texts of the app: an em is that of
// the page (components/guide/guide.tsx).

export const INK = "text-gray-900 dark:text-white";
const QUIET = "text-gray-600 dark:text-zinc-400";
const ACCENT = "text-indigo-700 dark:text-amber-400";
const RULE = "border-indigo-200/90 dark:border-zinc-700/55";
const SMALL_CAPITALS = "text-[0.6875rem] font-bold uppercase leading-4";

/** The frame of a picture. */
export const SHOT =
    "relative overflow-hidden rounded-2xl bg-white shadow-[0_0_0_1px_rgb(99_102_241/0.25),0_30px_70px_-30px_rgb(49_46_129/0.55)] dark:bg-zinc-950 dark:shadow-[0_0_0_1px_rgb(255_255_255/0.1),0_30px_80px_-20px_rgb(0_0_0/0.9)]";
/** What belongs to a picture and stands in columns under it. */
export const UNDER = "mt-6 gap-x-10";

/** A panel of its own for each section. Not see-through: the sky beside the page would colour its edges. */
export function Section({ id, children }: { id: GuideSectionId; children: ReactNode }) {
    return (
        <section
            id={id}
            aria-labelledby={`${id}-title`}
            className="mt-5 scroll-mt-[3.75rem] text-balance rounded-2xl border border-white bg-[#f1f5ff] px-4 pb-9 pt-8 sm:px-9 sm:pb-10 sm:pt-9 dark:border-zinc-700/60 dark:bg-[#161618]"
        >
            {children}
        </section>
    );
}

/** The heading of a section, where the thing is, and one sentence. The contents move the focus to the heading. */
export function SectionHead({ id, where, lead }: { id: GuideSectionId; where?: string; lead?: string }) {
    return (
        <>
            <h2 id={`${id}-title`} tabIndex={-1} className={cn("text-[1.75rem] font-bold leading-[1.2] tracking-[-0.01em] outline-hidden", INK)}>{guideSectionTitle(id)}</h2>
            {where && (
                <p className={cn("mt-1.5 flex items-center gap-[0.4em] text-[0.8667em] leading-normal", QUIET)}>
                    <MapPin className={cn("h-[1.05em] w-[1.05em] shrink-0", ACCENT)} />
                    {where}
                </p>
            )}
            {lead && <p className={cn("mt-[0.7rem] text-[1.0667em] leading-[1.6]", INK)}>{lead}</p>}
        </>
    );
}

/**
 * Text and picture side by side, the picture in the wider column: on the right, or with `flip`
 * on the left. On a page narrower than 1024px, which AppShell never is, they stand in one
 * column, the picture between the heading and the rest of the text - with `textFirst` after all
 * of it.
 */
export function Row({ head, visual, children, flip = false, textFirst = false }: {
    head: ReactNode;
    visual: ReactNode;
    children?: ReactNode;
    flip?: boolean;
    textFirst?: boolean;
}) {
    return (
        <div className={cn("flex flex-col gap-7 lg:grid lg:items-start lg:gap-x-14 lg:gap-y-0", flip ? "lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.9fr)]")}>
            <div className={cn("contents lg:block", flip ? "lg:order-2" : "lg:order-1")}>
                <div className="order-1">{head}</div>
                {children && <div className={cn("lg:mt-7", textFirst ? "order-2" : "order-3")}>{children}</div>}
            </div>
            <div className={cn("min-w-0", textFirst ? "order-3" : "order-2", flip ? "lg:order-1" : "lg:order-2")}>{visual}</div>
        </div>
    );
}

export function Items({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-[1.3em]", className)}>{children}</div>;
}

const ITEM_TITLE = cn("mb-[0.15em] text-[1em] font-[650] leading-[1.45]", INK);

/** One thing to say: a small heading and a sentence or two. */
export function Item({ title, level: Heading = "h3", className, children }: { title: string; level?: "h3" | "h4"; className?: string; children: ReactNode }) {
    return (
        <div className={className}>
            <Heading className={ITEM_TITLE}>{title}</Heading>
            <p>{children}</p>
        </div>
    );
}

/** Things to do that carry the numbers of a picture. */
export function Steps({ children, className }: { children: ReactNode; className?: string }) {
    return <ol className={cn("grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-[1.3em] min-[900px]:grid-cols-3", className)}>{children}</ol>;
}

export function Step({ number, title, level: Heading = "h3", children }: { number: number; title: string; level?: "h3" | "h4"; children: ReactNode }) {
    return (
        <li className="relative pl-[2.4em]">
            <span aria-hidden="true" className="absolute left-0 top-[0.08em] grid h-[1.75em] w-[1.75em] place-items-center rounded-full bg-indigo-700 text-[0.8em] font-bold leading-none text-white dark:bg-amber-400 dark:text-black">
                {number}
            </span>
            <Heading className={ITEM_TITLE}>{title}</Heading>
            <p>{children}</p>
        </li>
    );
}

/** A part of a section that tells one thing after the other, with the word that says when it comes. */
export function PartHead({ when, title }: { when: string; title: string }) {
    return (
        <>
            <p className={cn("mb-[0.35rem] tracking-[0.1em] text-[#596273] dark:text-[#9494a0]", SMALL_CAPITALS)}>{when}</p>
            <h3 className={cn("mb-4 text-xl font-bold leading-[1.3]", INK)}>{title}</h3>
        </>
    );
}

/** What has to be remembered. One in a section at most. */
export function GoodToKnow({ children }: { children: ReactNode }) {
    return (
        <aside className="mt-7 rounded-r-xl border-l-[3px] border-indigo-700 bg-indigo-100/80 px-[1.2em] pb-[1em] pt-[0.9em] dark:border-amber-400 dark:bg-amber-400/8">
            <p className={cn("mb-[0.3em] tracking-[0.12em]", SMALL_CAPITALS, ACCENT)}>Good to know</p>
            <p className={INK}>{children}</p>
        </aside>
    );
}

export function Caption({ children, className }: { children: ReactNode; className?: string }) {
    return <p className={cn("mt-3 text-[0.8667em] leading-normal", QUIET, className)}>{children}</p>;
}

/** The position of a switch, named in a sentence. */
export function Choice({ children }: { children: string }) {
    return <span className={cn("font-semibold", INK)}>{children}</span>;
}

/** The label of a title in the library, small enough for a line of text (components/ui/library-badge.tsx). */
export function InlineLabel({ list, children }: { list: "nest" | "planned"; children: string }) {
    return (
        <span className={cn("inline-flex items-center gap-[0.25em] whitespace-nowrap rounded-full px-[0.55em] py-[0.22em] align-[0.1em] text-[0.6875rem] font-bold uppercase leading-[1.2] tracking-[0.03em]", list === "nest" ? "bg-emerald-700 text-white dark:bg-emerald-800 dark:text-emerald-50" : "bg-sky-700 text-white dark:bg-sky-800 dark:text-sky-50")}>
            <Check className="h-[0.8125rem] w-[0.8125rem] stroke-[3]" />
            {children}
        </span>
    );
}

/** The keys of a place, a table for each: the name of the place is the heading of its rows. */
export function Keys({ places }: { places: readonly { name: string; keys: readonly (readonly [keys: readonly string[], action: string])[] }[] }) {
    return (
        <table className="w-full border-collapse">
            {/* For a screen reader: the rows speak for themselves. */}
            <thead className="sr-only">
                <tr><th scope="col">Keys</th><th scope="col">What they do</th></tr>
            </thead>
            {places.map(({ name, keys }, i) => (
                <tbody key={name}>
                    <tr>
                        <th colSpan={2} scope="rowgroup" className={cn("pb-[0.4em] text-left font-[650] leading-[1.45]", i > 0 && "pt-[1.3em]", INK)}>{name}</th>
                    </tr>
                    {keys.map(([names, action]) => (
                        <tr key={action}>
                            <td className={cn("w-[10.5em] whitespace-nowrap border-t py-[0.5em] pr-[1em] align-top", RULE)}>
                                {names.map((key) => (
                                    <kbd key={key} className={cn("mr-[0.3em] inline-block min-w-[1.7em] rounded-[0.3rem] border border-b-2 border-indigo-300 bg-white px-[0.4em] text-center [font-family:inherit] text-[0.84em] font-semibold leading-normal dark:border-zinc-600 dark:bg-zinc-800", INK)}>{key}</kbd>
                                ))}
                            </td>
                            <td className={cn("border-t py-[0.5em] align-top", RULE)}>{action}</td>
                        </tr>
                    ))}
                </tbody>
            ))}
        </table>
    );
}

export { RULE };
