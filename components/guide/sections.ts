/** The sections of the guide, in their order. The id is the address of a section: `/guide#watchlist`. */
export const GUIDE_GROUPS = [
    {
        name: "Getting started",
        sections: [
            { id: "collection", title: "Your collection" },
            { id: "adding", title: "Adding titles" },
            { id: "watchlist", title: "Watchlist & Random Pick" },
        ],
    },
    {
        name: "Features",
        sections: [
            { id: "filters", title: "Filters & search" },
            { id: "details", title: "Title details" },
            { id: "franchises", title: "Franchises" },
            // Not "top": Next.js takes `#top` for the top of the page.
            { id: "tops", title: "Top" },
            { id: "people", title: "People" },
        ],
    },
    {
        name: "Reference",
        sections: [
            { id: "personalization", title: "Personalization" },
            { id: "keyboard", title: "Keyboard shortcuts" },
            { id: "account", title: "Account & settings" },
            { id: "faq", title: "FAQ" },
        ],
    },
] as const;

export const GUIDE_SECTIONS = GUIDE_GROUPS.flatMap((group) => [...group.sections]);

export type GuideSectionId = (typeof GUIDE_SECTIONS)[number]["id"];

export function guideSectionTitle(id: GuideSectionId): string {
    return GUIDE_SECTIONS.find((section) => section.id === id)?.title ?? "";
}
