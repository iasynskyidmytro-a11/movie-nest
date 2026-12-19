// Run as a process of its own by `__tests__/infrastructure/mailer-tls.test.ts`: sends
// ONE message through lib/mailer.ts with the mail settings of its
// environment and prints, as one line of JSON, what came of it.
//
// Why a process of its own: whether a certificate is trusted is decided
// when a process starts (`NODE_EXTRA_CA_CERTS`), and `NODE_ENV` is what
// tells lib/mailer.ts that it runs in production. A test sets both here
// without touching the process the tests run in - and without any way to
// make the mail code trust a certificate from the inside.
//
// The address and the text are made up; the mail server is a stub on this
// computer.
import { sendEmail, MailSendError, configureMailerForTests, allowPlaintextToLoopbackForTests } from "@/lib/mailer";

async function main() {
    if (process.env.MAIL_TEST_LIMITS) {
        configureMailerForTests(JSON.parse(process.env.MAIL_TEST_LIMITS) as Parameters<typeof configureMailerForTests>[0]);
    }
    if (process.env.MAIL_TEST_ASK_FOR_PLAINTEXT === "yes") allowPlaintextToLoopbackForTests();

    const print = console.log;
    console.log = () => {};                       // "Email sent: <id>" is not the answer
    try {
        await sendEmail({
            to:      "person.to.protect@mail-test.example",
            subject: "Movie Nest: your sign-in code",
            text:    "Your Movie Nest sign-in code: 424242\nhttp://localhost:3000/login/link?token=secret-link-token-of-the-test",
            html:    "<p>424242</p>",
        });
        print(JSON.stringify({ sent: true }));
    } catch (err) {
        const failure = err as MailSendError;
        print(JSON.stringify({
            sent:               false,
            isMailSendError:    err instanceof MailSendError,
            outcome:            failure.outcome,
            kind:               failure.kind,
            recipientNeverSent: failure.recipientNeverSent,
        }));
    }
    // Asked to stay for a while: a connection that is closed while this
    // process still lives was closed by the mail code, not by the process ending.
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.MAIL_TEST_STAY_MS ?? 0)));
}

main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
});
