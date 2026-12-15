import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import {
  PlatformAdminError,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";
import { SuperAdminShell } from "@/components/super-admin/super-admin-shell";
import { MfaChallengeGate } from "@/components/super-admin/mfa-challenge-gate";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "NEDVIXCRM Control Center",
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

export default async function SuperAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let ctx: Awaited<ReturnType<typeof requirePlatformAdmin>>;
  try {
    ctx = await requirePlatformAdmin({ minRole: "admin" });
  } catch (err) {
    if (err instanceof PlatformAdminError && err.status === 401) {
      redirect("/super-admin/login");
    }

    if (err instanceof PlatformAdminError && err.code === "MFA_REQUIRED") {
      return <MfaChallengeGate />;
    }

    const message =
      err instanceof PlatformAdminError
        ? err.message
        : "Platform administrator access required.";
    const code = err instanceof PlatformAdminError ? err.code : "FORBIDDEN";

    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary-soft text-primary">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="text-lg font-semibold text-foreground">
            NEDVIXCRM Control Center
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">{message}</p>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            Code: {code}
          </p>
          <div className="mt-5 flex justify-center gap-3">
            <Link href="/dashboard">
              <Button variant="outline">Back to CRM</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <SuperAdminShell
      adminEmail={ctx.email}
      adminRole={ctx.role}
      mfaVerified={ctx.mfaVerified}
    >
      {children}
    </SuperAdminShell>
  );
}
