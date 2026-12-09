import { GuideContent } from "@/components/guide-content";
import { requireUserId } from "@/lib/auth/require-user";

// The `(app)` layout checks the session on a full page load only: on a
// navigation inside the app it is not rendered again, so the page asks
// itself (see lib/auth/require-user.ts).
export default async function GuidePage() {
    await requireUserId();
    return <GuideContent />;
}
