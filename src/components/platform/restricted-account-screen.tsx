"use client";

import { Ban, CalendarClock, LogOut, MessageCircle } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { ModeToggle } from "@/components/layout/mode-toggle";
import { Button } from "@/components/ui/button";
import {
  buildWhatsAppRenewalUrl,
  type AccountRestrictionCode,
} from "@/lib/platform/lifecycle";

export function RestrictedAccountScreen({
  code,
  organizationName,
  onSignOut,
}: {
  code: AccountRestrictionCode;
  organizationName: string;
  onSignOut: () => Promise<void>;
}) {
  const isExpired = code === "ACCOUNT_EXPIRED";
  const isNotActivated = code === "ACCOUNT_NOT_ACTIVATED";

  const title = isExpired
    ? "Your CRM Access Has Expired"
    : isNotActivated
      ? "Account Activation Pending"
      : "Account Access Restricted";

  const description = isExpired
    ? "Renew your NEDVIXCRM account to continue accessing your business features."
    : isNotActivated
      ? "Your NEDVIXCRM organization is scheduled for future activation. Please contact our team if you need immediate access."
      : "Your NEDVIXCRM account is currently suspended. Please contact our team to restore access.";

  const whatsappUrl = buildWhatsAppRenewalUrl(organizationName);

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="flex h-16 items-center justify-between border-b border-border px-4 sm:px-6">
        <div className="flex items-center gap-2.5">
          <BrandLogo size="sm" className="rounded-lg" />
          <span className="text-base font-bold tracking-tight text-foreground">
            NEDVIX<span className="text-primary">CRM</span>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <ModeToggle />
          <Button variant="outline" size="sm" onClick={() => void onSignOut()}>
            <LogOut className="mr-1.5 h-4 w-4" />
            Sign Out
          </Button>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <div className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 text-center shadow-sm sm:p-8">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-soft text-primary">
            {isExpired || isNotActivated ? (
              <CalendarClock className="h-7 w-7" />
            ) : (
              <Ban className="h-7 w-7" />
            )}
          </div>

          <h1 className="mt-5 text-2xl font-bold tracking-tight text-foreground">
            {title}
          </h1>

          {organizationName && (
            <p className="mt-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
              {organizationName}
            </p>
          )}

          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>

          <div className="mt-6 flex flex-col gap-3">
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full"
            >
              <Button className="h-11 w-full bg-primary text-base font-semibold text-primary-foreground hover:bg-primary-hover">
                <MessageCircle className="mr-2 h-5 w-5" />
                Contact NEDVIXCRM
              </Button>
            </a>
            <Button
              type="button"
              variant="outline"
              onClick={() => void onSignOut()}
              className="w-full"
            >
              <LogOut className="mr-2 h-4 w-4" />
              Sign Out
            </Button>
          </div>
        </div>
      </main>
    </div>
  );
}
