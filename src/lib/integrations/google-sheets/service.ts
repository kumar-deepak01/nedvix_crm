import type { SupabaseClient } from "@supabase/supabase-js";
import { getValidGoogleAccessToken } from "@/lib/integrations/core/google-oauth";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

export const GOOGLE_SHEETS_CRM_FIELDS = [
  "lead_id",
  "contact_name",
  "phone",
  "email",
  "lead_source",
  "assigned_agent",
  "pipeline",
  "pipeline_stage",
  "lead_temperature",
  "lead_score",
  "enquiry_date",
  "last_activity",
  "demo_request_status",
  "appointment_date",
  "followup_date",
  "deal_value",
  "admission_status",
  "verified_payment_status",
] as const;

export interface GoogleSheetsConfig {
  spreadsheet_id: string;
  spreadsheet_name: string;
  sheet_name: string;
  column_mapping: Record<string, string>; // e.g. { A: "lead_id", B: "contact_name", ... }
  triggers: string[];
}

/**
 * Prevents spreadsheet formula injection (CSV/Sheets macro attacks).
 * Any string starting with =, +, -, @, tab, or CR is prefixed with `'`.
 */
export function sanitizeSheetCell(value: unknown): string | number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : "";
  }
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str.slice(0, 5000);
}

function columnLetterToIndex(col: string): number {
  const upper = col.trim().toUpperCase();
  let idx = 0;
  for (let i = 0; i < upper.length; i++) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

export function buildSheetRowValues(
  record: Record<string, unknown>,
  columnMapping: Record<string, string>,
): Array<string | number> {
  const entries = Object.entries(columnMapping).filter(
    ([col, field]) => /^[A-Z]{1,2}$/i.test(col) && Boolean(field),
  );
  if (entries.length === 0) return [];
  const maxIdx = Math.max(...entries.map(([c]) => columnLetterToIndex(c)));
  const row: Array<string | number> = new Array(maxIdx + 1).fill("");
  for (const [col, field] of entries) {
    row[columnLetterToIndex(col)] = sanitizeSheetCell(record[field]);
  }
  return row;
}

export async function verifyGoogleSheetConnection(params: {
  admin: SupabaseClient;
  accountId: string;
  spreadsheetId: string;
}): Promise<{ ok: boolean; title?: string; sheets?: string[]; error?: string }> {
  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_sheets",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const res = await fetch(
    `${SHEETS_API}/${encodeURIComponent(params.spreadsheetId)}?fields=properties.title,sheets.properties.title`,
    {
      headers: { Authorization: `Bearer ${tokenRes.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  const json = (await res.json().catch(() => null)) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    return {
      ok: false,
      error: json?.error?.message || `Google Sheets HTTP ${res.status}`,
    };
  }

  return {
    ok: true,
    title: json?.properties?.title,
    sheets: (json?.sheets ?? [])
      .map((s) => s.properties?.title)
      .filter((t): t is string => Boolean(t)),
  };
}

export async function createGoogleSpreadsheet(params: {
  admin: SupabaseClient;
  accountId: string;
  title: string;
  sheetName?: string;
}): Promise<{ ok: boolean; spreadsheetId?: string; sheetName?: string; error?: string }> {
  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_sheets",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const sheetTitle = params.sheetName?.trim() || "Leads";
  const res = await fetch(SHEETS_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokenRes.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      properties: { title: params.title.trim() || "NEDVIXCRM Leads" },
      sheets: [{ properties: { title: sheetTitle } }],
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => null)) as {
    spreadsheetId?: string;
    error?: { message?: string };
  } | null;
  if (!res.ok || !json?.spreadsheetId) {
    return {
      ok: false,
      error: json?.error?.message || `Failed to create spreadsheet (${res.status})`,
    };
  }
  return { ok: true, spreadsheetId: json.spreadsheetId, sheetName: sheetTitle };
}

/**
 * Incrementally creates or updates a single CRM lead row in Google Sheets
 * using deterministic row mapping in `integration_sync_mappings` so duplicate
 * rows are never created and existing customer columns/formulas stay intact.
 */
export async function syncRecordToGoogleSheet(params: {
  admin: SupabaseClient;
  accountId: string;
  entityType: "deal" | "contact";
  entityId: string;
  record: Record<string, unknown>;
  triggerEvent: string;
}): Promise<{ ok: boolean; action?: "inserted" | "updated" | "skipped"; error?: string }> {
  const active = await isAccountActiveForBackground(params.accountId);
  if (!active) return { ok: false, error: "Organization is restricted." };

  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select("status, event_sharing_enabled, config")
    .eq("account_id", params.accountId)
    .eq("provider", "google_sheets")
    .maybeSingle();

  if (
    !integration ||
    integration.status !== "connected" ||
    !integration.event_sharing_enabled
  ) {
    return { ok: true, action: "skipped" };
  }

  const cfg = (integration.config ?? {}) as Partial<GoogleSheetsConfig>;
  if (!cfg.spreadsheet_id || !cfg.sheet_name || !cfg.column_mapping) {
    return { ok: false, error: "Google Sheets mapping is incomplete." };
  }
  if (
    params.triggerEvent !== "manual_export" &&
    Array.isArray(cfg.triggers) &&
    cfg.triggers.length > 0 &&
    !cfg.triggers.includes(params.triggerEvent)
  ) {
    return { ok: true, action: "skipped" };
  }

  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_sheets",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const rowValues = buildSheetRowValues(params.record, cfg.column_mapping);
  if (rowValues.length === 0) {
    return { ok: true, action: "skipped" };
  }

  const containerId = `${cfg.spreadsheet_id}:${cfg.sheet_name}`;
  const { data: existingMap } = await params.admin
    .from("integration_sync_mappings")
    .select("id, external_id, external_container_id")
    .eq("account_id", params.accountId)
    .eq("provider", "google_sheets")
    .eq("entity_type", params.entityType)
    .eq("entity_id", params.entityId)
    .maybeSingle();

  if (
    existingMap &&
    existingMap.external_container_id === containerId &&
    /^\d+$/.test(existingMap.external_id)
  ) {
    const rowNum = existingMap.external_id;
    const range = encodeURIComponent(`${cfg.sheet_name}!A${rowNum}`);
    const updRes = await fetch(
      `${SHEETS_API}/${encodeURIComponent(cfg.spreadsheet_id)}/values/${range}?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: [rowValues] }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (updRes.ok) {
      await params.admin
        .from("integration_sync_mappings")
        .update({ last_synced_at: new Date().toISOString() })
        .eq("id", existingMap.id);
      return { ok: true, action: "updated" };
    }
    if (updRes.status !== 400 && updRes.status !== 404) {
      return { ok: false, error: `Google Sheets update failed (${updRes.status})` };
    }
    // Row may have been manually deleted/reordered; clear stale mapping and re-append safely.
    await params.admin
      .from("integration_sync_mappings")
      .delete()
      .eq("id", existingMap.id);
  }

  const appendRange = encodeURIComponent(`${cfg.sheet_name}!A1`);
  const appendRes = await fetch(
    `${SHEETS_API}/${encodeURIComponent(cfg.spreadsheet_id)}/values/${appendRange}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: [rowValues] }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  const appendJson = (await appendRes.json().catch(() => null)) as {
    updates?: { updatedRange?: string };
    error?: { message?: string };
  } | null;

  if (!appendRes.ok) {
    return {
      ok: false,
      error: appendJson?.error?.message || `Sheets append failed (${appendRes.status})`,
    };
  }

  const rangeMatch = appendJson?.updates?.updatedRange?.match(/![A-Z]+(\d+)/);
  const newRowNum = rangeMatch?.[1] ?? "2";
  await params.admin.from("integration_sync_mappings").upsert(
    {
      account_id: params.accountId,
      provider: "google_sheets",
      entity_type: params.entityType,
      entity_id: params.entityId,
      external_id: newRowNum,
      external_container_id: containerId,
      sync_origin: "crm",
      last_synced_at: new Date().toISOString(),
    },
    { onConflict: "account_id,provider,entity_type,entity_id" },
  );

  await params.admin
    .from("organization_integrations")
    .update({
      last_successful_event_at: new Date().toISOString(),
      last_error: null,
    })
    .eq("account_id", params.accountId)
    .eq("provider", "google_sheets");

  return { ok: true, action: "inserted" };
}
