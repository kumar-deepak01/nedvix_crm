"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import {
  ArrowLeft,
  Calendar,
  FileSpreadsheet,
  Globe,
  Loader2,
  PhoneCall,
  Webhook,
  Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  INTEGRATION_REGISTRY,
  type IntegrationProviderId,
  type IntegrationRegistryEntry,
  type IntegrationStatus,
} from "@/lib/integrations/registry";

const MetaAdsPanel = dynamic(
  () => import("./meta-ads-panel").then((m) => m.MetaAdsPanel),
  {
    loading: () => (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    ),
  },
);

const ProviderConfigPanel = dynamic(
  () => import("./provider-config-panel").then((m) => m.ProviderConfigPanel),
  {
    loading: () => (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    ),
  },
);

interface IntegrationCardItem extends IntegrationRegistryEntry {
  status: IntegrationStatus;
}

function IntegrationLogo({ id }: { id: IntegrationProviderId }) {
  if (id === "meta_ads") {
    return (
      <svg
        viewBox="0 0 24 24"
        className="h-6 w-6 text-[#0866FF]"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M12 2.04c-5.5 0-10 4.49-10 10.02 0 5 3.66 9.15 8.44 9.9v-7H7.9v-2.9h2.54V9.85c0-2.51 1.49-3.89 3.78-3.89 1.09 0 2.23.19 2.23.19v2.47h-1.26c-1.24 0-1.63.77-1.63 1.56v1.88h2.78l-.45 2.9h-2.33v7a10 10 0 0 0 8.44-9.9c0-5.53-4.5-10.02-10-10.02Z" />
      </svg>
    );
  }
  if (id === "ai_voice_calling") {
    return <PhoneCall className="h-5 w-5 text-primary" />;
  }
  if (id === "google_ads") {
    return <Globe className="h-5 w-5 text-[#4285F4]" />;
  }
  if (id === "google_calendar") {
    return <Calendar className="h-5 w-5 text-[#1A73E8]" />;
  }
  if (id === "google_sheets") {
    return <FileSpreadsheet className="h-5 w-5 text-[#0F9D58]" />;
  }
  if (id === "razorpay") {
    return <span className="text-sm font-bold text-[#2563EB]">R</span>;
  }
  if (id === "make") {
    return <Workflow className="h-5 w-5 text-[#6D00CC]" />;
  }
  return <Webhook className="h-5 w-5 text-muted-foreground" />;
}

function StatusPill({
  availability,
  status,
}: {
  availability: IntegrationRegistryEntry["availability"];
  status: IntegrationStatus;
}) {
  if (availability === "coming_soon") {
    return (
      <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
        Coming Soon
      </span>
    );
  }
  const map: Record<IntegrationStatus, { label: string; cls: string }> = {
    connected: {
      label: "Connected",
      cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    },
    paused: {
      label: "Paused",
      cls: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    },
    action_required: {
      label: "Action Required",
      cls: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
    },
    not_connected: {
      label: "Not Connected",
      cls: "border-border bg-muted text-muted-foreground",
    },
  };
  const info = map[status];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${info.cls}`}
    >
      {info.label}
    </span>
  );
}

export function IntegrationsHub() {
  return (
    <Suspense fallback={null}>
      <IntegrationsHubInner />
    </Suspense>
  );
}

function IntegrationsHubInner() {
  const searchParams = useSearchParams();
  const metaParam = searchParams.get("meta");
  const [items, setItems] = useState<IntegrationCardItem[]>(() =>
    INTEGRATION_REGISTRY.map((entry) => ({
      ...entry,
      status: "not_connected",
    })),
  );
  const [activeProvider, setActiveProvider] =
    useState<IntegrationProviderId | null>(() =>
      metaParam === "select" || metaParam === "failed" || metaParam === "cancelled"
        ? "meta_ads"
        : null,
    );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (
      metaParam === "select" ||
      metaParam === "failed" ||
      metaParam === "cancelled"
    ) {
      setActiveProvider("meta_ads");
    }
  }, [metaParam]);

  const loadIntegrations = useCallback(async () => {
    try {
      const res = await fetch("/api/integrations");
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json.integrations)) {
        setItems(json.integrations);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIntegrations();
  }, [loadIntegrations]);

  if (activeProvider) {
    const activeEntry = items.find((i) => i.id === activeProvider);
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setActiveProvider(null)}
          >
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            All Integrations
          </Button>
          <div>
            <h2 className="text-lg font-semibold text-foreground">
              {activeEntry?.name ?? "Integration"}
            </h2>
            <p className="text-xs text-muted-foreground">
              {activeEntry?.description ?? ""}
            </p>
          </div>
        </div>
        {activeProvider === "meta_ads" ? (
          <MetaAdsPanel onStatusChange={loadIntegrations} />
        ) : (
          <ProviderConfigPanel
            provider={activeProvider}
            title={activeEntry?.name ?? activeProvider}
            description={activeEntry?.description ?? ""}
            onStatusChange={loadIntegrations}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-foreground">Integrations</h2>
        <p className="text-sm text-muted-foreground">
          Connect your favourite tools and automate your business workflows.
        </p>
      </div>

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-44 animate-pulse rounded-xl border border-border bg-muted/40"
            />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => {
            const isFunctional = item.availability === "functional";
            const buttonLabel = !isFunctional
              ? "Coming Soon"
              : item.status === "not_connected"
                ? `Connect ${item.name}`
                : "Manage";

            return (
              <div
                key={item.id}
                className={`flex flex-col justify-between rounded-xl border border-border bg-card p-5 transition-colors ${
                  isFunctional
                    ? "hover:border-primary/40"
                    : "opacity-75"
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-muted/40">
                      <IntegrationLogo id={item.id} />
                    </div>
                    <StatusPill
                      availability={item.availability}
                      status={item.status}
                    />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {item.name}
                      </h3>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {item.categoryLabel}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                      {item.description}
                    </p>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-border/60">
                  <Button
                    type="button"
                    size="sm"
                    variant={
                      isFunctional && item.status === "not_connected"
                        ? "default"
                        : "outline"
                    }
                    disabled={!isFunctional}
                    onClick={() => {
                      if (isFunctional) setActiveProvider(item.id);
                    }}
                    className="w-full"
                  >
                    {buttonLabel}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
