'use client';

import { Separator } from "@/components/ui/separator";

interface SeparatorWithTextProps {
    text: string;
    className?: string;
}

export function SeparatorWithText({ text, className = '' }: SeparatorWithTextProps) {
    return (
        <div className={`relative flex items-center py-4 ${className}`}>
            <Separator className="w-[6.25rem] flex-grow bg-zinc-700" />
            <span className="mx-3 text-sm text-zinc-400 flex-shrink-0">{text}</span>
            <Separator className="w-[6.25rem] flex-grow bg-zinc-700" />
        </div>
    );
}