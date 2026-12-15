import type { Metadata } from "next";
import type { ReactNode } from "react";
import { BrandLogo } from "@/components/brand-logo";

export const metadata: Metadata = {
  title: "Activate Organization — NEDVIXCRM",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function ActivateOwnerLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div
      data-mode="light"
      data-theme="amber"
      className="flex min-h-screen flex-col items-center justify-center bg-background px-4 py-8 text-foreground"
    >
      <div className="mb-6 flex items-center gap-2.5">
        <BrandLogo size="sm" className="rounded-lg" />
        <span className="text-lg font-bold tracking-tight text-foreground">
          NEDVIX<span className="text-primary">CRM</span>
        </span>
      </div>
      {children}
    </div>
  );
}
