import Link from "next/link";
import { ArrowRight } from "lucide-react";

export const HEADING = "[font-family:Raleway,sans-serif] font-bold leading-[1.06] tracking-[-0.01em] text-balance";

export function StartLink({ children }: { children: string }) {
    return (
        <Link
            href="/login"
            className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-7 py-3.5 text-[0.95rem] font-semibold text-black transition-colors hover:bg-amber-300"
        >
            {children} <ArrowRight className="h-4 w-4" />
        </Link>
    );
}
