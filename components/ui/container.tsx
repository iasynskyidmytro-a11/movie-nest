import { cn } from "@/lib/utils";

interface ContainerProps {
  children: React.ReactNode;
  className?: string;
}

export function Container({ children, className }: ContainerProps) {
  return (
      <div
          className={cn(
              "w-full max-w-[1920px] [@media(max-height:1080px)]:max-w-[2000px] mx-auto",
              className
          )}
      >
        {children}
      </div>
  );
}