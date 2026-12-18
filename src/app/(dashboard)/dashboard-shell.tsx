"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  AuthProvider,
  useAuth,
  type InitialAuthHydration,
} from "@/hooks/use-auth";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { AccountAccessAlert } from "@/components/layout/account-access-alert";
import { PresenceHeartbeat } from "@/components/presence/presence-heartbeat";
import { BrowserNotificationsListener } from "@/components/notifications/browser-notifications-listener";
import { AssignmentToastListener } from "@/components/notifications/assignment-toast-listener";
import { LockedFeatureUpgrade } from "@/components/platform/locked-feature-upgrade";
import { RestrictedAccountScreen } from "@/components/platform/restricted-account-screen";
import { getModuleForPathname } from "@/lib/platform/modules";

// Auth-gated dashboard shell. Extracted from the layout so the layout
// itself can stay a server component and export metadata (noindex) —
// client components can't export Next's metadata object.

function DashboardShellInner({ children }: { children: React.ReactNode }) {
  const {
    user,
    loading,
    account,
    lockedModules,
    entitlementsLoading,
    accountRestriction,
    signOut,
  } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations("DashboardShell");

  // Sidebar drawer state — only used on mobile. On lg+ the sidebar is
  // always visible and this stays at `false` (ignored by the component).
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const totalUnread = useTotalUnread({
    enabled: Boolean(user && !accountRestriction),
    accountId: account?.id ?? null,
  });

  useEffect(() => {
    const onMobileChat = (e: Event) => {
      const detail = (e as CustomEvent<{ open?: boolean }>).detail;
      setMobileChatOpen(Boolean(detail?.open));
    };
    window.addEventListener("wacrm:mobile-chat-open", onMobileChat);
    return () => window.removeEventListener("wacrm:mobile-chat-open", onMobileChat);
  }, []);

  useEffect(() => {
    if (!loading && !user) {
      router.push("/login");
    }
  }, [user, loading, router]);

  if (loading) {
    return (
      <div className="flex h-[100dvh] items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        </div>
      </div>
    );
  }

  if (!user) return null;

  if (accountRestriction) {
    return (
      <RestrictedAccountScreen
        code={accountRestriction}
        organizationName={account?.name ?? ""}
        onSignOut={signOut}
      />
    );
  }

  const activeModule = getModuleForPathname(pathname);
  const isModuleLocked =
    activeModule !== null && lockedModules.includes(activeModule);

  const isFullscreenMobileChat = pathname.startsWith("/inbox") && mobileChatOpen;

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-background">
      {/* Reports this tab's online/away presence once we know a user is
          signed in. Headless — renders nothing. */}
      <PresenceHeartbeat />
      {/* Desktop alerts for new customer messages (opt-in via Settings →
          Your profile). Headless — renders nothing. */}
      <BrowserNotificationsListener />
      <AssignmentToastListener />
      <Sidebar open={sidebarOpen} onClose={closeSidebar} totalUnread={totalUnread} />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className={isFullscreenMobileChat ? "hidden lg:block" : undefined}>
          <Header onOpenSidebar={() => setSidebarOpen(true)} />
        </div>
        {/* Thinner horizontal padding on mobile so cards have room to breathe. */}
        <main className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-6">
          {/* Above every page: writes are being rejected and here's why.
              Renders nothing unless the account/role failed to resolve. */}
          <AccountAccessAlert />
          {activeModule && entitlementsLoading ? (
            <div className="flex h-64 items-center justify-center">
              <div className="h-7 w-7 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : isModuleLocked && activeModule ? (
            <LockedFeatureUpgrade
              moduleId={activeModule}
              organizationName={account?.name ?? ""}
            />
          ) : (
            children
          )}
        </main>
        <MobileBottomNav
          onOpenMore={() => setSidebarOpen(true)}
          totalUnread={totalUnread}
          hidden={isFullscreenMobileChat}
        />
      </div>
    </div>
  );
}

export function DashboardShell({
  children,
  initialAuth = null,
}: {
  children: React.ReactNode;
  initialAuth?: InitialAuthHydration | null;
}) {
  return (
    <AuthProvider initialAuth={initialAuth}>
      <DashboardShellInner>{children}</DashboardShellInner>
    </AuthProvider>
  );
}
