'use client';

import { Container } from "@/components/ui/container";
import { Dashboard } from "@/components/dashboard";
import { MovieFromSearch } from "@/types/movie";

interface DashboardWrapperProps {
    media: MovieFromSearch[];
    mode: 'nest' | 'wishlist';
}

export function DashboardWrapper({ media, mode }: DashboardWrapperProps) {
    return (
        <div className="flex-1 h-full">
            <Container className="flex-1 flex flex-col overflow-hidden px-4 sm:px-6 lg:px-8">
                <Dashboard media={media} mode={mode} />
            </Container>
        </div>
    );
}
