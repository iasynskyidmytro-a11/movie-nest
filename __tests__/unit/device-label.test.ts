import { describe, it, expect } from "vitest";
import { deviceLabel, UNKNOWN_DEVICE } from "@/lib/auth/device-label";

// Real-world User-Agent strings. Most of them contain the names of several
// browsers and systems at once - which is the whole difficulty.
const UA = {
    chromeWindows:   "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    edgeWindows:     "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    firefoxWindows:  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    operaWindows:    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0",
    safariMac:       "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
    chromeMac:       "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    firefoxLinux:    "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    chromeLinux:     "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    chromeAndroid:   "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    samsungAndroid:  "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
    firefoxAndroid:  "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
    edgeAndroid:     "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0",
    safariIphone:    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    chromeIphone:    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
    firefoxIphone:   "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15",
    edgeIphone:      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15",
    safariIpadOld:   "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1",
    // What an iPad sends today: indistinguishable from a Mac.
    safariIpadNow:   "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
    chromeChromeOS:  "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    curl:            "curl/8.5.0",
};

describe("deviceLabel", () => {
    it.each([
        ["Chrome on Windows",            UA.chromeWindows,  "Windows",  "Chrome"],
        ["Edge on Windows",              UA.edgeWindows,    "Windows",  "Edge"],
        ["Firefox on Windows",           UA.firefoxWindows, "Windows",  "Firefox"],
        ["Opera on Windows",             UA.operaWindows,   "Windows",  "Opera"],
        ["Safari on a Mac",              UA.safariMac,      "macOS",    "Safari"],
        ["Chrome on a Mac",              UA.chromeMac,      "macOS",    "Chrome"],
        ["Firefox on Linux",             UA.firefoxLinux,   "Linux",    "Firefox"],
        ["Chrome on Linux",              UA.chromeLinux,    "Linux",    "Chrome"],
        ["Chrome on Android",            UA.chromeAndroid,  "Android",  "Chrome"],
        ["Samsung Internet on Android",  UA.samsungAndroid, "Android",  "Samsung Internet"],
        ["Firefox on Android",           UA.firefoxAndroid, "Android",  "Firefox"],
        ["Edge on Android",              UA.edgeAndroid,    "Android",  "Edge"],
        ["Safari on an iPhone",          UA.safariIphone,   "iOS",      "Safari"],
        ["Chrome on an iPhone",          UA.chromeIphone,   "iOS",      "Chrome"],
        ["Firefox on an iPhone",         UA.firefoxIphone,  "iOS",      "Firefox"],
        ["Edge on an iPhone",            UA.edgeIphone,     "iOS",      "Edge"],
        ["Safari on an older iPad",      UA.safariIpadOld,  "iOS",      "Safari"],
        ["Chrome on a Chromebook",       UA.chromeChromeOS, "ChromeOS", "Chrome"],
    ])("%s", (_name, userAgent, os, browser) => {
        expect(deviceLabel(userAgent)).toEqual({ os, browser });
    });

    it("an iPad today says it is a Mac - labelled macOS (known and accepted)", () => {
        expect(deviceLabel(UA.safariIpadNow)).toEqual({ os: "macOS", browser: "Safari" });
    });

    it.each([
        ["no header at all", undefined],
        ["null",             null],
        ["an empty string",  ""],
        ["not a browser",    UA.curl],
        ["not a string",     42 as unknown as string],
    ])("%s: both words are Unknown, nothing throws", (_name, userAgent) => {
        expect(deviceLabel(userAgent)).toEqual({ os: UNKNOWN_DEVICE, browser: UNKNOWN_DEVICE });
    });

    it("only words from the fixed lists come back - never a piece of the header itself", () => {
        const allowedOs      = ["Windows", "Android", "iOS", "ChromeOS", "macOS", "Linux", UNKNOWN_DEVICE];
        const allowedBrowser = ["Edge", "Opera", "Samsung Internet", "Firefox", "Chrome", "Safari", UNKNOWN_DEVICE];
        const hostile = [
            ...Object.values(UA),
            "<script>alert(1)</script> Windows Chrome/1",
            "Windows'; DROP TABLE \"UserSession\"; -- Firefox/1",
            "x".repeat(100_000) + " Windows Chrome/1",
        ];

        for (const userAgent of hostile) {
            const { os, browser } = deviceLabel(userAgent);
            expect(allowedOs).toContain(os);
            expect(allowedBrowser).toContain(browser);
        }
    });

    it("a header far longer than any real one is cut before it is examined", () => {
        // The recognisable words sit beyond the cut-off, so they are not seen.
        expect(deviceLabel("x".repeat(5000) + " Windows Chrome/131.0")).toEqual({ os: UNKNOWN_DEVICE, browser: UNKNOWN_DEVICE });
    });
});
