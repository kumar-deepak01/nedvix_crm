"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Calendar,
  GitBranch,
  Lock,
  Menu,
  MessageSquare,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { getModuleForPathname } from "@/lib/platform/modules";

interface MobileBottomNavProps {
  onOpenMore: () => void;
  hidden?: boolean;
}

const PRIMARY_ITEMS = [
  { href: "/inbox", labelKey: "inbox", icon: MessageSquare },
  { href: "/contacts", labelKey: "contacts", icon: Users },
  { href: "/calendar", labelKey: "calendar", icon: Calendar },
  { href: "/pipelines", labelKey: "pipelines", icon: GitBranch },
] as const;

export function MobileBottomNav({
  onOpenMore,
  hidden = false,
}: MobileBottomNavProps) {
  const pathname = usePathname();
  const t = useTranslations("Sidebar");
  const { lockedModules } = useAuth();
  const totalUnread = useTotalUnread();

  if (hidden) return null;

  return (
    <nav
      aria-label="Mobile navigation"
      className="flex shrink-0 items-center justify-around border-t border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85 px-1 pt-1 pb-[max(0.35rem,env(safe-area-inset-bottom))] lg:hidden"
    >
      {PRIMARY_ITEMS.map((item) => {
        const moduleId = getModuleForPathname(item.href);
        const isLocked = moduleId ? lockedModules.includes(moduleId) : false;
        const isActive =
          pathname === item.href || pathname.startsWith(`${item.href}/`);
        const showBadge = item.href === "/inbox" && totalUnread > 0;

        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "relative flex min-h-[44px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[11px] font-medium transition-colors",
              isActive
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <div className="relative flex items-center justify-center">
              <item.icon className="h-5 w-5" />
              {showBadge && (
                <span className="absolute -right-2.5 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold text-primary-foreground">
                  {totalUnread > 99 ? "99+" : totalUnread}
                </span>
              )}
              {isLocked && (
                <Lock className="absolute -right-2 -top-1 h-3 w-3 text-amber-500" />
              )}
            </div>
            <span className="truncate max-w-full">
              {t(item.labelKey as string)}
            </span>
          </Link>
        );
      })}

      <button
        type="button"
        onClick={onOpenMore}
        aria-label="More modules"
        className="flex min-h-[44px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <Menu className="h-5 w-5" />
        <span className="truncate">More</span>
      </button>
    </nav>
  );
}
