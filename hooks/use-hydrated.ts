import { useSyncExternalStore } from "react";

const neverChanges = () => () => {};

/** False in the page that the server sends, true as soon as its scripts run. On a page that is reached by a link it is true from the start. */
export function useHydrated(): boolean {
    return useSyncExternalStore(neverChanges, () => true, () => false);
}
