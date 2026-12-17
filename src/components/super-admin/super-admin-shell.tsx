"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  Activity,
  BarChart3,
  Building2,
  Crown,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  PlusCircle,
  Settings,
  Shield,
  ShieldCheck,
  UserCheck,
  X,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { ModeToggle } from "@/components/layout/mode-toggle";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { PlatformRole } from "@/lib/platform/admin-auth";

interface SuperAdminNavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  phaseBadge?: string;
}

const NAV_ITEMS: SuperAdminNavItem[] = [
  { href: "/super-admin", label: "Overview", icon: LayoutDashboard },
  {
    href: "/super-admin/organizations",
    label: "Organizations",
    icon: Building2,
    phaseBadge: "SA2",
  },
  {
    href: "/super-admin/create-account",
    label: "Create Account",
    icon: PlusCircle,
    phaseBadge: "SA2",
  },
  {
    href: "/super-admin/features",
    label: "Feature Access",
    icon: Lock,
    phaseBadge: "SA3",
  },
  {
    href: "/super-admin/usage",
    label: "Resource Usage",
    icon: BarChart3,
    phaseBadge: "SA5",
  },
  {
    href: "/super-admin/admins",
    label: "Platform Administrators",
    icon: UserCheck,
  },
  {
    href: "/super-admin/audit-logs",
    label: "Activity Logs",
    icon: Activity,
  },
  {
    href: "/super-admin/settings",
    label: "Platform Settings",
    icon: Settings,
  },
];

export function SuperAdminShell({
  adminEmail,
  adminRole,
  mfaVerified,
  children,
}: {
  adminEmail: string;
  adminRole: PlatformRole;
  mfaVerified: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleSignOut = async () => {
    await createClient().auth.signOut();
    window.location.href = "/login";
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-16 items-center justify-between border-b border-sidebar-border px-4">
        <Link
          href="/super-admin"
          className="flex items-center gap-2.5"
          onClick={() => setMobileOpen(false)}
        >
          <BrandLogo size="sm" className="rounded-lg" />
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-tight text-foreground">
              NEDVIX<span className="text-primary">CRM</span>
            </div>
            <div className="text-[11px] font-medium text-muted-foreground">
              Control Center
            </div>
          </div>
        </Link>
        <button
          type="button"
          className="rounded-md p-1 text-muted-foreground hover:bg-muted lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active =
            item.href === "/super-admin"
              ? pathname === "/super-admin"
              : pathname.startsWith(item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className={cn(
                "flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-primary-soft text-foreground ring-1 ring-primary/30"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <span className="flex items-center gap-2.5">
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0",
                    active ? "text-primary" : "text-muted-foreground",
                  )}
                />
                <span>{item.label}</span>
              </span>
              {item.phaseBadge && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  {item.phaseBadge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <div className="border-t border-sidebar-border p-3">
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold capitalize text-foreground">
              {adminRole === "owner" ? (
                <Crown className="h-3 w-3 text-primary" />
              ) : (
                <Shield className="h-3 w-3 text-primary" />
              )}
              {adminRole}
            </span>
            <span
              className={cn(
                "inline-flex items-center gap-1 text-[11px] font-medium",
                mfaVerified ? "text-emerald-600" : "text-amber-600",
              )}
            >
              {mfaVerified ? (
                <>
                  <ShieldCheck className="h-3 w-3" /> MFA
                </>
              ) : (
                <>
                  <KeyRound className="h-3 w-3" /> No MFA
                </>
              )}
            </span>
          </div>
          <p className="mt-2 truncate text-xs text-muted-foreground">
            {adminEmail}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <Link href="/dashboard" className="flex-1">
              <Button variant="outline" size="sm" className="w-full text-xs">
                CRM App
              </Button>
            </Link>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleSignOut}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-[100dvh] bg-background text-foreground">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-border lg:block">
        <div className="sticky top-0 h-[100dvh]">{sidebarContent}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 h-full w-64 border-r border-border bg-sidebar">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-border bg-background/95 px-4 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="rounded-md p-2 text-muted-foreground hover:bg-muted lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div>
              <h1 className="text-sm font-semibold text-foreground sm:text-base">
                NEDVIXCRM Control Center
              </h1>
              <p className="hidden text-xs text-muted-foreground sm:block">
                Private Company Administration
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <ModeToggle />
          </div>
        </header>

        <main className="min-w-0 flex-1 overflow-x-hidden p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
