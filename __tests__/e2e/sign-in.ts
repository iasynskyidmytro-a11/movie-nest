import { OUTBOX_URL } from "./addresses";
import { expect, type Page } from "./test";

/** From the sign-in form to the pressed button, with the code of the email. A new address becomes an account. */
export async function signIn(page: Page, email: string): Promise<void> {
    await page.getByPlaceholder("Email").fill(email);
    await page.getByRole("button", { name: "Send code" }).click();

    // Shown once the mail server has taken the letter.
    const codeField = page.getByPlaceholder("6-digit code");
    await expect(codeField).toBeVisible();
    const letters = (await (await page.request.get(OUTBOX_URL)).json()) as string[];
    const letter = letters.findLast((text) => text.includes(`To: ${email}`));
    const code = /sign-in code: (\d{6})/.exec(letter ?? "")?.[1];
    expect(code, "the code in the email").toBeDefined();

    // Typed and not filled in: a `fill` that fails prints the value, and the log of CI is public.
    await codeField.click();
    await page.keyboard.type(code ?? "");
    await page.getByRole("button", { name: "Sign in" }).click();
}
