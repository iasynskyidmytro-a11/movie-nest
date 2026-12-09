"use client";

import { useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "@/hooks/use-toast";

export function HomeNotifications() {
    const searchParams = useSearchParams();
    const router = useRouter();

    useEffect(() => {
        if (searchParams.get("deleted") === "true") {
            toast({
                title: "Account deleted",
                description: "Your account and all associated data have been permanently deleted.",
            });
            const params = new URLSearchParams(searchParams.toString());
            params.delete("deleted");
            router.replace(params.size > 0 ? `/?${params}` : "/");
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return null;
}
