const TEXT = Symbol.for("movienest.settingError");

/**
 * A setting of the server is missing or wrong. This is the one error whose text
 * goes into the log of production, because without the name of the variable
 * nobody could repair the start. So the text is made of names of variables,
 * allowed values and limits only, never of the value that was found: a secret
 * can stand in the wrong variable.
 *
 * The text is kept under a symbol, not read from `message`: Next.js rewrites
 * the message of a failed start. No data from outside can carry the symbol.
 * `instanceof` would not do: the routes and `instrumentation.ts` are bundled
 * apart, and each bundle can have a class of its own.
 */
export class SettingError extends Error {
    constructor(text: string) {
        super(text);
        this.name = "SettingError";
        Object.defineProperty(this, TEXT, { value: text });
    }
}

/** The text of a `SettingError`; null for anything else. */
export function settingErrorText(err: unknown): string | null {
    try {
        const text = (err as Record<symbol, unknown> | null | undefined)?.[TEXT];
        return typeof text === "string" ? text : null;
    } catch {
        return null;
    }
}
