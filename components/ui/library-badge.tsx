import { Check } from "lucide-react";

type LibraryBadgeState = "in-nest" | "in-wishlist";

// All status badge styles live here; a new surface reuses a variant or
// extends this table. Nest: green, Planned (wishlist): sky, in both themes.
// A label must not read as a button: a tinted pill with a check mark, no
// border or solid fill, in a slot as tall as the button it replaces, so a row
// does not jump when "Add" turns into it. Hover-overlay labels are a bar the
// size of the "View Details" button below, so the status is not the loudest
// thing on the card. `corner` is a small solid tag on a poster.
//   - corner:         movie-card / top-movie-card poster top-right (solid tag, blur + shadow-md)
//   - overlay:        movie-card / top-movie-card hover overlay (on a darkened poster: stronger tint, white words)
//   - overlayCompact: the same in movie-card's dense grid card (`compact`, the /people filmography)
//   - inline:         movie-card list-view right action area; bulk-import locked row
//   - row:            full-width slot of a vertical action stack (no render site at the moment)
//   - modal:          media-details preview-action row (half of it)
//   - card:           compact label (no render site at the moment)
type LibraryBadgeVariant = "corner" | "overlay" | "overlayCompact" | "inline" | "row" | "modal" | "card";

const CORNER = {
    base:     "inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md leading-none shadow-md backdrop-blur-sm cursor-default",
    icon:     "w-2.5 h-2.5 stroke-[3]",
    nest:     "bg-emerald-600 text-white border border-emerald-400/60",
    wishlist: "bg-sky-600 text-white border border-sky-400/60",
};

interface PillStyle {
    // The outer box, as tall as the button whose place the label takes. In
    // rem, like the buttons: windows up to 1080 px high raise the root font
    // size (app/globals.css). Beside a button with a 1px border the slot gets
    // a transparent one (content-box): those windows are also zoomed to 0.75
    // and the border rounds up, so a fixed "+2px" would be half a pixel short.
    slot:     string;
    // Size and shape of the pill and of its words.
    pill:     string;
    icon:     string;
    // Lies on a darkened poster (the hover overlay): stronger tint, white words.
    onPoster: boolean;
}

const PILLS: Record<Exclude<LibraryBadgeVariant, "corner">, PillStyle> = {
    // The slot keeps the height of the Add button the label replaces; the
    // bar inside it matches the View Details button below: its padding,
    // words, icon and line height, and a transparent border where the button
    // has a real one.
    overlay: {
        slot:     "flex items-center justify-center box-content border-y border-transparent min-h-[2.5rem] [@media(max-height:1080px)]:min-h-[2.25rem]",
        pill:     "w-full justify-center rounded-lg border border-transparent gap-2 px-4 py-2 text-xs leading-4",
        icon:     "w-3.5 h-3.5",
        onPoster: true,
    },
    overlayCompact: {
        slot:     "flex items-center justify-center box-content border-y border-transparent min-h-[1.75rem]",
        pill:     "w-full justify-center rounded-lg border border-transparent gap-1.5 px-2.5 py-1.5 text-xs leading-4",
        icon:     "w-3.5 h-3.5",
        onPoster: true,
    },
    modal: {
        slot:     "flex items-center justify-center min-h-10",
        pill:     "rounded-full leading-none gap-1.5 px-3.5 py-2 text-sm [@media(max-height:1080px)]:text-xs",
        icon:     "w-4 h-4",
        onPoster: false,
    },
    row: {
        slot:     "w-full flex items-center justify-center box-content border-y border-transparent min-h-[1.75rem]",
        pill:     "rounded-full leading-none gap-1.5 px-3 py-1.5 text-xs",
        icon:     "w-3 h-3",
        onPoster: false,
    },
    inline: {
        slot:     "inline-flex items-center self-center h-8",
        pill:     "rounded-full leading-none gap-1.5 px-3 py-1.5 text-xs",
        icon:     "w-3 h-3",
        onPoster: false,
    },
    card: {
        slot:     "inline-flex items-center",
        pill:     "rounded-full leading-none gap-1.5 px-3 py-1.5 text-[11px]",
        icon:     "w-3 h-3",
        onPoster: false,
    },
};

const TINTS = {
    poster: {
        nest:     "bg-emerald-500/35 text-white ring-1 ring-emerald-300/50 backdrop-blur-sm",
        wishlist: "bg-sky-500/35 text-white ring-1 ring-sky-300/50 backdrop-blur-sm",
    },
    surface: {
        nest:     "bg-emerald-600/15 text-emerald-800 dark:bg-emerald-400/20 dark:text-emerald-200",
        wishlist: "bg-sky-600/15 text-sky-800 dark:bg-sky-400/20 dark:text-sky-200",
    },
};

const LABELS: Record<LibraryBadgeState, { text: string; tooltip: string }> = {
    "in-nest":     { text: "In Nest",     tooltip: "In your Nest" },
    "in-wishlist": { text: "Planned", tooltip: "In your Planned list" },
};

export function LibraryBadge({
    state,
    variant,
    className,
}: {
    state:      LibraryBadgeState;
    variant:    LibraryBadgeVariant;
    className?: string;
}) {
    const inNest = state === "in-nest";
    const { text, tooltip } = LABELS[state];
    const extra  = className ? ` ${className}` : "";
    if (variant === "corner") {
        return (
            <span title={tooltip} className={`${CORNER.base} ${inNest ? CORNER.nest : CORNER.wishlist}${extra}`}>
                <Check className={CORNER.icon} />
                {text}
            </span>
        );
    }
    const p    = PILLS[variant];
    const tint = TINTS[p.onPoster ? "poster" : "surface"];
    return (
        <span title={tooltip} className={`${p.slot} cursor-default${extra}`}>
            <span className={`inline-flex items-center font-bold uppercase tracking-wide ${p.pill} ${inNest ? tint.nest : tint.wishlist}`}>
                <Check className={`${p.icon} stroke-[3]`} />
                {text}
            </span>
        </span>
    );
}
