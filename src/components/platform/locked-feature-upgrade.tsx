"use client";

import { Check, Lock, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  buildWhatsAppUpgradeUrl,
  CRM_MODULE_MAP,
  type CrmModuleId,
} from "@/lib/platform/modules";

export function LockedFeatureUpgrade({
  moduleId,
  organizationName,
}: {
  moduleId: CrmModuleId;
  organizationName: string;
}) {
  const mod = CRM_MODULE_MAP[moduleId];
  const upgradeUrl = buildWhatsAppUpgradeUrl(moduleId, organizationName);

  return (
    <div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-4 py-8">
      <div className="w-full max-w-xl rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-soft text-primary">
          <Lock className="h-7 w-7" />
        </div>

        <div className="mt-5 text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-3 py-1 text-xs font-semibold text-foreground">
            <Lock className="h-3 w-3 text-primary" />
            {mod.label}
          </span>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-foreground">
            {mod.upgradeTitle}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {mod.upgradeDescription}
          </p>
        </div>

        <div className="mt-6 rounded-xl border border-border bg-card-2 p-4 sm:p-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            What You Get
          </p>
          <ul className="mt-3 space-y-2.5">
            {mod.upgradeBenefits.map((benefit) => (
              <li
                key={benefit}
                className="flex items-start gap-2.5 text-sm text-foreground"
              >
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
                  <Check className="h-3.5 w-3.5" />
                </span>
                <span>{benefit}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-6 flex flex-col items-center gap-3">
          <a
            href={upgradeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full"
          >
            <Button className="h-11 w-full bg-primary text-base font-semibold text-primary-foreground hover:bg-primary-hover">
              <MessageCircle className="mr-2 h-5 w-5" />
              Upgrade Now
            </Button>
          </a>
          <p className="text-center text-xs text-muted-foreground">
            Contact the NEDVIXCRM team to enable this feature.
          </p>
        </div>
      </div>
    </div>
  );
}
