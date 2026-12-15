// ============================================================
// /join/[token] layout — minimal full-bleed dark shell.
//
// The route group sits outside both `(auth)` and `(dashboard)`
// because it's hybrid: the page must render for anonymous
// visitors (to show "Sign up to join Acme") *and* for signed-in
// users (to show "Accept invite"). Reusing `(auth)`'s layout
// would funnel signed-in users through the middleware's auth-
// page redirect; reusing `(dashboard)` would funnel anonymous
// visitors through its login redirect. A dedicated layout
// avoids both.
//
// Styling matches the login / signup pages — centered card on a
// slate-950 background — so the join experience feels like a
// natural step in the auth funnel rather than a foreign page.
//
// Referrer-Policy: no-referrer
//   The plaintext invite token lives in the URL path. Without
//   this header, any externally-loaded resource (third-party
//   font, CDN script, image) would receive the full join URL in
//   its `Referer` header. The /join page doesn't currently load
//   anything external, but `Referrer-Policy: no-referrer` is a
//   cheap belt-and-braces guard against future regressions
//   accidentally leaking tokens. Per Next.js 16's `metadata`
//   export, this surfaces as `<meta name="referrer" content="no-referrer">`.
// ============================================================

import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { BrandLogo } from '@/components/brand-logo';

const INVITE_TITLE = "NEDVIXCRM — Smart CRM & Business Automation";
const INVITE_DESCRIPTION =
  "Manage customers, automate WhatsApp conversations, track leads and grow your business with NEDVIXCRM.";
const INVITE_IMAGE = "https://nedvixcrm.nedvixventures.online/nedvix.jpeg";

export const metadata: Metadata = {
  title: INVITE_TITLE,
  description: INVITE_DESCRIPTION,
  referrer: 'no-referrer',
  // Belt-and-braces against an invite URL ending up in search
  // results if a join page is ever crawled.
  robots: { index: false, follow: false },
  openGraph: {
    type: "website",
    siteName: "NEDVIXCRM",
    title: INVITE_TITLE,
    description: INVITE_DESCRIPTION,
    url: "https://nedvixcrm.nedvixventures.online",
    images: [
      {
        url: INVITE_IMAGE,
        width: 1024,
        height: 1024,
        alt: "NEDVIXCRM",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: INVITE_TITLE,
    description: INVITE_DESCRIPTION,
    images: [INVITE_IMAGE],
  },
};

export default function JoinLayout({ children }: { children: ReactNode }) {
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
