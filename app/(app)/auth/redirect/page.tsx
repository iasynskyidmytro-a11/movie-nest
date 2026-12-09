import { redirect } from "next/navigation";

// Post-login landing: always /nest, the library is the home base for new
// and returning users. /nest's empty state guides first-time users;
// sending everyone to /discover is a detour for users with a full library.
export default function PostLoginRedirect() {
  redirect("/nest");
}
