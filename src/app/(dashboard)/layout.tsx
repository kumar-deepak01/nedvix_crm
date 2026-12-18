import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DashboardShell } from "./dashboard-shell";
import { resolveServerIdentity } from "@/lib/platform/identity";
import { AccessDeniedScreen } from "@/components/platform/access-denied-screen";

// Server layout whose only job is to declare "do not index" metadata
// for the authed app and enforce server-side identity routing before
// rendering the organization DashboardShell.
export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const identity = await resolveServerIdentity();

  if (identity.kind === "unauthenticated") {
    redirect("/login");
  }

  if (identity.kind === "platform_only_admin") {
    redirect("/super-admin");
  }

  if (
    identity.kind === "inactive_platform_admin" ||
    identity.kind === "no_access"
  ) {
    redirect("/access-denied");
  }

  if (identity.kind === "temporary_error") {
    return (
      <AccessDeniedScreen
        reason="temporary_error"
        detail={identity.errorMessage}
      />
    );
  }

  return (
    <DashboardShell initialAuth={identity.hydration ?? null}>
      {children}
    </DashboardShell>
  );
}
