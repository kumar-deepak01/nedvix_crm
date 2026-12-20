import { isDeliverableUrl } from "@/lib/webhooks/ssrf";

const MAX_REQUEST_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface SafeHttpResult {
  ok: boolean;
  status: number;
  bodyText: string;
  json: unknown;
  error?: string;
}

/**
 * Validates an outbound URL against SSRF rules (publicly routable HTTPS/HTTP,
 * no loopback/RFC1918/link-local/metadata IPs) before any network call.
 */
export async function validateSafeOutboundUrl(
  rawUrl: string,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Destination URL is required." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid destination URL." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only HTTPS or HTTP URLs are supported." };
  }
  const deliverable = await isDeliverableUrl(trimmed);
  if (!deliverable) {
    return {
      ok: false,
      error:
        "Destination URL resolves to a private, loopback, or restricted network address.",
    };
  }
  return { ok: true, url: trimmed };
}

/**
 * Performs an SSRF-safe outbound HTTP request with redirect blocking,
 * payload size limits, and bounded timeout.
 */
export async function safeOutboundFetch(params: {
  url: string;
  method?: "GET" | "POST" | "PUT";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}): Promise<SafeHttpResult> {
  const check = await validateSafeOutboundUrl(params.url);
  if (!check.ok) {
    return { ok: false, status: 0, bodyText: "", json: null, error: check.error };
  }

  if (params.body && Buffer.byteLength(params.body, "utf8") > MAX_REQUEST_BYTES) {
    return {
      ok: false,
      status: 0,
      bodyText: "",
      json: null,
      error: "Request payload exceeds 256 KB limit.",
    };
  }

  const timeout = Math.min(30_000, Math.max(1000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  try {
    const res = await fetch(check.url, {
      method: params.method ?? "POST",
      headers: params.headers,
      body: params.body,
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        status: res.status,
        bodyText: "",
        json: null,
        error: "Redirects are blocked for outbound security.",
      };
    }

    const bodyText = (await res.text().catch(() => "")).slice(0, 16_384);
    let json: unknown = null;
    try {
      json = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      json = null;
    }

    return {
      ok: res.ok,
      status: res.status,
      bodyText,
      json,
      error: res.ok ? undefined : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      bodyText: "",
      json: null,
      error: err instanceof Error ? err.message : "Outbound request failed",
    };
  }
}
