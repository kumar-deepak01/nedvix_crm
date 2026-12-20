import type { MetaMessagingEventName } from "./types";

export const META_CAPI_GRAPH_VERSION =
  process.env.META_GRAPH_API_VERSION?.trim() || "v21.0";

const GRAPH_BASE = `https://graph.facebook.com/${META_CAPI_GRAPH_VERSION}`;
const REQUEST_TIMEOUT_MS = 10_000;

export interface MetaDatasetVerificationResult {
  ok: boolean;
  datasetName?: string;
  wabaName?: string;
  ownerBusinessId?: string;
  error?: string;
}

export interface MetaCapiEventPayloadInput {
  wabaId: string;
  ctwaClid: string;
  eventName: MetaMessagingEventName;
  eventTimeUnix: number;
  eventId: string;
  testEventCode?: string;
  customData?: {
    currency: string;
    value: string;
  };
}

export interface MetaCapiSendResult {
  ok: boolean;
  eventsReceived?: number;
  fbtraceId?: string;
  retryable: boolean;
  authInvalid: boolean;
  error?: string;
}

function sanitizeMetaError(raw: unknown, status: number): {
  message: string;
  code?: number;
} {
  if (raw && typeof raw === "object") {
    const errObj = (raw as { error?: Record<string, unknown> }).error;
    if (errObj && typeof errObj === "object") {
      const msg =
        typeof errObj.message === "string"
          ? errObj.message
          : `Meta API error (${status})`;
      const code = typeof errObj.code === "number" ? errObj.code : undefined;
      return { message: msg.slice(0, 300), code };
    }
  }
  return { message: `Meta API returned HTTP ${status}` };
}

/**
 * Verifies dataset existence, WABA validity, and token authorization
 * server-side via Meta Graph API without logging or returning credentials.
 */
export async function verifyMetaDatasetConnection(params: {
  accessToken: string;
  wabaId: string;
  datasetId: string;
  metaBusinessId?: string;
}): Promise<MetaDatasetVerificationResult> {
  const { accessToken, wabaId, datasetId, metaBusinessId } = params;
  if (!accessToken || !wabaId || !datasetId) {
    return {
      ok: false,
      error: "Access token, WABA ID, and Dataset ID are required.",
    };
  }

  try {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    };

    const [datasetRes, wabaRes] = await Promise.all([
      fetch(
        `${GRAPH_BASE}/${encodeURIComponent(datasetId)}?fields=id,name,owner_business`,
        { method: "GET", headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
      ),
      fetch(
        `${GRAPH_BASE}/${encodeURIComponent(wabaId)}?fields=id,name,owner_business_info`,
        { method: "GET", headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
      ),
    ]);

    const datasetBody = await datasetRes.json().catch(() => null);
    if (!datasetRes.ok) {
      const parsed = sanitizeMetaError(datasetBody, datasetRes.status);
      return {
        ok: false,
        error: `Dataset verification failed: ${parsed.message}`,
      };
    }

    const wabaBody = await wabaRes.json().catch(() => null);
    if (!wabaRes.ok) {
      const parsed = sanitizeMetaError(wabaBody, wabaRes.status);
      return {
        ok: false,
        error: `WABA verification failed: ${parsed.message}`,
      };
    }

    const datasetOwnerId =
      (datasetBody as { owner_business?: { id?: string } } | null)
        ?.owner_business?.id ?? undefined;
    const wabaOwnerId =
      (wabaBody as { owner_business_info?: { id?: string } } | null)
        ?.owner_business_info?.id ?? undefined;

    if (
      metaBusinessId &&
      datasetOwnerId &&
      datasetOwnerId !== metaBusinessId
    ) {
      return {
        ok: false,
        error:
          "Dataset owner business ID does not match the configured Meta Business Account.",
      };
    }

    if (datasetOwnerId && wabaOwnerId && datasetOwnerId !== wabaOwnerId) {
      return {
        ok: false,
        error:
          "Dataset and WhatsApp Business Account belong to different Meta Business portfolios.",
      };
    }

    return {
      ok: true,
      datasetName:
        (datasetBody as { name?: string } | null)?.name ?? datasetId,
      wabaName: (wabaBody as { name?: string } | null)?.name ?? wabaId,
      ownerBusinessId: datasetOwnerId ?? wabaOwnerId,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Meta connection check failed: ${err.message}`
          : "Meta connection check failed",
    };
  }
}

/**
 * Builds an official Meta Conversions API for Business Messaging payload.
 * Never includes PII, message transcripts, AI prompts, or internal notes.
 */
export function buildMetaCapiPayload(input: MetaCapiEventPayloadInput) {
  const eventEntry: Record<string, unknown> = {
    event_name: input.eventName,
    event_time: input.eventTimeUnix,
    event_id: input.eventId,
    action_source: "business_messaging",
    messaging_channel: "whatsapp",
    user_data: {
      whatsapp_business_account_id: input.wabaId,
      ctwa_clid: input.ctwaClid,
    },
  };

  if (input.eventName === "Purchase" && input.customData) {
    eventEntry.custom_data = {
      currency: input.customData.currency,
      value: input.customData.value,
    };
  }

  const body: Record<string, unknown> = {
    data: [eventEntry],
  };

  if (input.testEventCode?.trim()) {
    body.test_event_code = input.testEventCode.trim();
  }

  return body;
}

export async function sendMetaCapiEvent(params: {
  accessToken: string;
  datasetId: string;
  payload: ReturnType<typeof buildMetaCapiPayload>;
}): Promise<MetaCapiSendResult> {
  const { accessToken, datasetId, payload } = params;
  try {
    const res = await fetch(
      `${GRAPH_BASE}/${encodeURIComponent(datasetId)}/events`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const parsed = sanitizeMetaError(json, res.status);
      const authInvalid =
        res.status === 401 ||
        res.status === 403 ||
        parsed.code === 190 ||
        parsed.code === 10 ||
        parsed.code === 200;
      const retryable =
        !authInvalid &&
        (res.status === 429 ||
          res.status >= 500 ||
          parsed.code === 4 ||
          parsed.code === 17 ||
          parsed.code === 32 ||
          parsed.code === 613);
      return {
        ok: false,
        retryable,
        authInvalid,
        error: parsed.message,
      };
    }

    const eventsReceived =
      typeof (json as { events_received?: unknown } | null)?.events_received ===
      "number"
        ? ((json as { events_received: number }).events_received)
        : undefined;
    const fbtraceId =
      typeof (json as { fbtrace_id?: unknown } | null)?.fbtrace_id === "string"
        ? ((json as { fbtrace_id: string }).fbtrace_id)
        : undefined;

    return {
      ok: true,
      eventsReceived,
      fbtraceId,
      retryable: false,
      authInvalid: false,
    };
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      authInvalid: false,
      error:
        err instanceof Error ? err.message : "Meta CAPI network request failed",
    };
  }
}
