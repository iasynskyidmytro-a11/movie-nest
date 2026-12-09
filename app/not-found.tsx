import Link from "next/link";
import { Glitch } from "@/components/ui/glitch";

export default function NotFound() {
    return (
        <main className="
      h-screen
      flex flex-col items-center justify-start
      pt-52
      bg-black text-white
    ">
            <Glitch fontSize={200}>404</Glitch>
            <p className="mt-2 text-yellow-300 text-xl">
                Please check the URL or go&nbsp;
                <Link href="/" className="underline text-orange-500">home</Link>.
            </p>
        </main>
    );
}
