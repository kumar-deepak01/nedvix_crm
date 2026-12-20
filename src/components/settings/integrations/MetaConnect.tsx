"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";

type Item = { id: string; name: string };
type Result = {
  url?: string;
  businesses?: Item[];
  wabas?: Item[];
  ads?: Item[] | null;
  datasetId?: string;
  connected?: boolean;
  error?: string;
};

const btn =
  "min-h-11 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

function Pick({
  label,
  items,
  value,
  change,
}: {
  label: string;
  items: Item[];
  value: string;
  change: (s: string) => void;
}) {
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      <span className="font-medium text-foreground">{label}</span>
      <select
        className="min-h-11 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-foreground"
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        <option value="">Choose an account</option>
        {items.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name} · {x.id}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function MetaConnect({
  manual,
  onSaved,
}: {
  manual: ReactNode;
  onSaved: () => void;
}) {
  const { accountId, user } = useAuth();
  const mode = useSearchParams().get("meta");
  const [ready, setReady] = useState(mode === "select");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(
    mode === "failed"
      ? "Login expired or failed. Try again."
      : mode === "cancelled"
        ? "Login cancelled. Your settings are unchanged."
        : "",
  );
  const [businesses, setBusinesses] = useState<Item[]>([]);
  const [businessId, setBusiness] = useState("");
  const [wabas, setWabas] = useState<Item[]>([]);
  const [wabaId, setWaba] = useState("");
  const [ads, setAds] = useState<Item[] | null>([]);
  const [adAccountId, setAd] = useState("");
  const [datasetId, setDataset] = useState("");
  const [consent, setConsent] = useState(false);
  const [done, setDone] = useState(false);

  // Clear pending client selections when organization or user session changes.
  useEffect(() => {
    setBusinesses([]);
    setBusiness("");
    setWabas([]);
    setWaba("");
    setAds([]);
    setAd("");
    setDataset("");
    setConsent(false);
  }, [accountId, user?.id]);

  useEffect(() => {
    if (mode === "select") setReady(true);
    if (mode === "failed") setError("Login expired or failed. Try again.");
    if (mode === "cancelled")
      setError("Login cancelled. Your settings are unchanged.");
  }, [mode]);

  async function run(action: string, extra: Record<string, unknown> = {}) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/integrations/meta-ads/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const r: Result = await response.json();
      if (!response.ok) {
        throw new Error(r.error || "Request failed");
      }
      if (action === "start" && r.url) {
        window.location.assign(r.url);
        return;
      }
      if (action === "businesses") {
        setBusinesses(r.businesses || []);
        if (!r.businesses?.length) {
          setError("No accessible businesses. Check your Meta permissions.");
        }
      }
      if (action === "assets") {
        setWabas(r.wabas || []);
        setAds(r.ads ?? null);
        if (!r.wabas?.length) {
          setError(
            "This business does not show your CRM WhatsApp account. Try another business or check access.",
          );
        }
      }
      if (action === "dataset") {
        setDataset(r.datasetId || "");
      }
      if (action === "cancel" || r.connected) {
        setReady(false);
        const url = new URL(window.location.href);
        url.searchParams.delete("meta");
        window.history.replaceState(null, "", url);
        if (r.connected) {
          setDone(true);
          onSaved();
        }
      }
    } catch (err) {
      setError(
        err instanceof Error && err.message !== "Request failed"
          ? err.message
          : "Could not complete setup. Check access and the WhatsApp dataset in Events Manager, or reconnect.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div>
        <h3 className="font-semibold text-foreground">Connect Meta Ads</h3>
        <p className="text-sm text-muted-foreground">
          Choose the business behind your WhatsApp ads. Event sharing stays off
          until you enable it.
        </p>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
        >
          {error}
        </p>
      )}

      {done ? (
        <p
          role="status"
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
        >
          Connected. Review your conversion rules before enabling event sharing.
        </p>
      ) : (
        <fieldset disabled={busy} className="grid min-w-0 gap-4">
          {!ready ? (
            <div>
              <button
                type="button"
                className={btn}
                onClick={() => void run("start")}
              >
                Connect with Meta
              </button>
            </div>
          ) : (
            <>
              {!businesses.length ? (
                <div>
                  <button
                    type="button"
                    className={btn}
                    onClick={() => void run("businesses")}
                  >
                    Show my businesses
                  </button>
                </div>
              ) : (
                <Pick
                  label="Business portfolio"
                  items={businesses}
                  value={businessId}
                  change={(id) => {
                    setBusiness(id);
                    setWabas([]);
                    setWaba("");
                    setAds([]);
                    setAd("");
                    setDataset("");
                    setConsent(false);
                    if (id) void run("assets", { businessId: id });
                  }}
                />
              )}

              {!!wabas.length && (
                <Pick
                  label="WhatsApp Business account"
                  items={wabas}
                  value={wabaId}
                  change={(id) => {
                    setWaba(id);
                    setDataset("");
                    setConsent(false);
                    if (id) void run("dataset", { businessId, wabaId: id });
                  }}
                />
              )}

              {ads === null && (
                <p className="text-xs text-muted-foreground">
                  Optional ad accounts unavailable. You can continue.
                </p>
              )}

              {!!ads?.length && (
                <Pick
                  label="Ad account (optional)"
                  items={ads}
                  value={adAccountId}
                  change={setAd}
                />
              )}

              {datasetId && (
                <>
                  <p className="break-all text-xs font-medium text-foreground">
                    Linked WhatsApp dataset · {datasetId}
                  </p>
                  <label className="flex items-start gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 accent-primary"
                      checked={consent}
                      onChange={(e) => setConsent(e.target.checked)}
                    />
                    <span>
                      I confirm our organization has the required consent and
                      complies with Meta Business Tools Terms.
                    </span>
                  </label>
                  <div>
                    <button
                      type="button"
                      className={btn}
                      disabled={!consent}
                      onClick={() =>
                        void run("connect", {
                          businessId,
                          wabaId,
                          datasetId,
                          adAccountId,
                          consent,
                        })
                      }
                    >
                      Verify &amp; connect
                    </button>
                  </div>
                </>
              )}

              <div>
                <button
                  type="button"
                  className="min-h-11 text-xs text-muted-foreground underline hover:text-foreground"
                  onClick={() => void run("cancel")}
                >
                  Cancel setup
                </button>
              </div>
            </>
          )}
          {busy && (
            <span role="status" className="text-xs text-muted-foreground">
              Connecting…
            </span>
          )}
        </fieldset>
      )}

      {!ready && !done && (
        <details className="rounded-lg border border-border/70 p-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
            Advanced · Manual setup
          </summary>
          <div className="mt-4">{manual}</div>
        </details>
      )}
    </section>
  );
}
