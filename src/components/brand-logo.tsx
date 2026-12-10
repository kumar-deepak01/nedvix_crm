import Image from "next/image";
import { cn } from "@/lib/utils";

interface BrandLogoProps {
  size?: "sm" | "lg";
  className?: string;
}

const SIZE_MAP = {
  sm: { px: 36, box: "h-9 w-9 rounded-lg" },
  lg: { px: 56, box: "h-14 w-14 rounded-xl" },
} as const;

/**
 * Nedvix Ventures brand logo mark, switching automatically between the light
 * (`nedvix.jpeg`) and dark (`nedvixdark.jpeg`) variants to match the active theme.
 */
export function BrandLogo({ size = "sm", className }: BrandLogoProps) {
  const { px, box } = SIZE_MAP[size];

  return (
    <div
      className={cn(
        "relative shrink-0 overflow-hidden border border-border/60 bg-white dark:bg-[#111111]",
        box,
        className,
      )}
    >
      <Image
        src="/nedvix.jpeg"
        alt="Nedvix Ventures"
        width={px}
        height={px}
        className="h-full w-full object-cover dark:hidden"
        priority
      />
      <Image
        src="/nedvixdark.jpeg"
        alt="Nedvix Ventures"
        width={px}
        height={px}
        className="hidden h-full w-full object-cover dark:block"
        priority
      />
    </div>
  );
}
