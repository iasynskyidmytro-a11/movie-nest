/**
 * What is remembered about the device behind a session: two short words
 * from the fixed lists below, shown in the list of active sessions so a
 * person can tell their own sign-ins apart.
 *
 * The User-Agent string itself is never stored - only what this function
 * returns - and nothing else about the device is looked at (no IP address,
 * no location, no fingerprint).
 *
 * Approximate on purpose. Known inaccuracy: an iPad in Safari presents
 * itself as a Mac and is labelled "macOS".
 */
export type DeviceLabel = { os: string; browser: string };

export const UNKNOWN_DEVICE = "Unknown";

// A real User-Agent is a few hundred characters; anything far longer is not
// one, and is not worth running patterns over.
const MAX_USER_AGENT_LENGTH = 1024;

// First match wins, so the order is part of the logic.
const OS_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
    ["Windows",  /Windows/i],
    // Before Linux: Android says "Linux" too.
    ["Android",  /Android/i],
    // Before macOS: these say "like Mac OS X".
    ["iOS",      /iPhone|iPad|iPod/i],
    ["ChromeOS", /CrOS/i],
    ["macOS",    /Macintosh|Mac OS X/i],
    ["Linux",    /Linux/i],
];

// Almost every browser also says "Chrome" and "Safari"; the ones that are
// neither have to be recognised before those two.
const BROWSER_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
    ["Edge",             /Edg(?:e|A|iOS)?\//i],
    ["Opera",            /OPR\/|Opera/i],
    ["Samsung Internet", /SamsungBrowser\//i],
    ["Firefox",          /Firefox\/|FxiOS\//i],
    ["Chrome",           /Chrome\/|CriOS\//i],
    ["Safari",           /Safari\//i],
];

const firstMatch = (patterns: ReadonlyArray<readonly [string, RegExp]>, text: string) =>
    patterns.find(([, pattern]) => pattern.test(text))?.[0] ?? UNKNOWN_DEVICE;

export function deviceLabel(userAgent: string | null | undefined): DeviceLabel {
    const text = typeof userAgent === "string" ? userAgent.slice(0, MAX_USER_AGENT_LENGTH) : "";
    return {
        os:      firstMatch(OS_PATTERNS, text),
        browser: firstMatch(BROWSER_PATTERNS, text),
    };
}
