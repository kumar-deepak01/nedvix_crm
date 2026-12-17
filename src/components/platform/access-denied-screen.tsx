"use client";

import { useState } from "react";
import { AlertTriangle, LogOut, RefreshCw, ShieldAlert } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { BrandLogo } from "@/components/brand-logo";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function AccessDeniedScreen({
  reason = "no_access",
  detail,
}: {
  reason?: "no_access" | "inactive_platform_admin" | "temporary_error";
  detail?: string | null;
}) {
  const [signingOut, setSigningOut] = useState(false);

  const isTempError = reason === "temporary_error";
  const isInactiveAdmin = reason === "inactive_platform_admin";

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await createClient().auth.signOut();
    } finally {
      window.location.href = isInactiveAdmin ? "/super-admin/login" : "/login";
    }
  };

  return (
    <div
      data-mode="light"
      data-theme="amber"
      className="flex min-h-screen flex-col items-center justify-center bg-background px-4 py-8 text-foreground"
    >
      <Card className="w-full max-w-md border-border bg-card shadow-sm">
        <CardHeader className="items-center text-center">
          <BrandLogo size="lg" className="mb-2" />
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-600">
            {isTempError ? (
              <AlertTriangle className="h-6 w-6" />
            ) : (
              <ShieldAlert className="h-6 w-6" />
            )}
          </div>
          <CardTitle className="text-xl font-bold text-foreground">
            {isTempError
              ? "Unable to Verify Account Access"
              : isInactiveAdmin
                ? "Administrator Account Inactive"
                : "Access Denied"}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {isTempError
              ? "A temporary database or network error prevented us from verifying your workspace permissions."
              : isInactiveAdmin
                ? "Your platform administrator access is currently inactive and no organization workspace is linked."
                : "Your signed-in account does not have an active organization workspace or platform administrator role."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {detail && (
            <div className="rounded-lg border border-border bg-card-2 px-3 py-2 text-xs text-muted-foreground">
              {detail}
            </div>
          )}

          {isTempError && (
            <Button
              type="button"
              onClick={() => window.location.reload()}
              className="h-10 w-full bg-primary font-semibold text-primary-foreground hover:bg-primary-hover"
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Retry Verification
            </Button>
          )}

          <Button
            type="button"
            variant={isTempError ? "outline" : "default"}
            disabled={signingOut}
            onClick={() => void handleSignOut()}
            className="h-10 w-full"
          >
            <LogOut className="mr-2 h-4 w-4" />
            {signingOut ? "Signing out..." : "Sign Out"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
