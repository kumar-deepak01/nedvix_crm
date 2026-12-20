import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getValidGoogleAccessToken } from "@/lib/integrations/core/google-oauth";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";

const GCAL_API = "https://www.googleapis.com/calendar/v3";

export interface GoogleCalendarConfig {
  calendar_id: string;
  two_way_sync: boolean;
  auto_meet_link: boolean;
  reminder_minutes: number;
  member_calendar_map: Record<string, string>;
}

export async function listGoogleCalendars(params: {
  admin: SupabaseClient;
  accountId: string;
}): Promise<{
  ok: boolean;
  calendars?: Array<{ id: string; summary: string; primary?: boolean; timeZone?: string }>;
  error?: string;
}> {
  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_calendar",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const res = await fetch(`${GCAL_API}/users/me/calendarList`, {
    headers: { Authorization: `Bearer ${tokenRes.accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => null)) as {
    items?: Array<{ id: string; summary: string; primary?: boolean; timeZone?: string }>;
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    return {
      ok: false,
      error: json?.error?.message || `Google Calendar HTTP ${res.status}`,
    };
  }
  return { ok: true, calendars: json?.items ?? [] };
}

export async function getGoogleFreeBusy(params: {
  admin: SupabaseClient;
  accountId: string;
  calendarIds: string[];
  timeMin: string;
  timeMax: string;
}): Promise<{ ok: boolean; busy?: Record<string, Array<{ start: string; end: string }>>; error?: string }> {
  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_calendar",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const res = await fetch(`${GCAL_API}/freeBusy`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokenRes.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      timeMin: params.timeMin,
      timeMax: params.timeMax,
      items: params.calendarIds.map((id) => ({ id })),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => null)) as {
    calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    return { ok: false, error: json?.error?.message || `FreeBusy HTTP ${res.status}` };
  }
  const busy: Record<string, Array<{ start: string; end: string }>> = {};
  for (const [calId, val] of Object.entries(json?.calendars ?? {})) {
    busy[calId] = val.busy ?? [];
  }
  return { ok: true, busy };
}

/**
 * Creates or updates a Google Calendar event for a CRM appointment,
 * optionally generating a Google Meet link and storing `external_calendar_event_id`
 * and `meeting_link` back onto `calendar_events` without sync loops.
 */
export async function syncCrmAppointmentToGoogleCalendar(params: {
  admin: SupabaseClient;
  accountId: string;
  appointment: {
    id: string;
    title: string;
    description?: string | null;
    start_at: string;
    end_at: string;
    timezone: string;
    assigned_user_id?: string | null;
    meeting_link?: string | null;
    external_calendar_event_id?: string | null;
  };
}): Promise<{ ok: boolean; externalEventId?: string; meetLink?: string; error?: string }> {
  const active = await isAccountActiveForBackground(params.accountId);
  if (!active) return { ok: false, error: "Organization is restricted." };

  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select("status, event_sharing_enabled, config")
    .eq("account_id", params.accountId)
    .eq("provider", "google_calendar")
    .maybeSingle();

  if (!integration || integration.status !== "connected" || !integration.event_sharing_enabled) {
    return { ok: true };
  }

  const cfg = (integration.config ?? {}) as Partial<GoogleCalendarConfig>;
  const targetCalendarId =
    (params.appointment.assigned_user_id &&
      cfg.member_calendar_map?.[params.appointment.assigned_user_id]) ||
    cfg.calendar_id ||
    "primary";

  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_calendar",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const body: Record<string, unknown> = {
    summary: params.appointment.title,
    description: params.appointment.description ?? "",
    start: {
      dateTime: params.appointment.start_at,
      timeZone: params.appointment.timezone,
    },
    end: {
      dateTime: params.appointment.end_at,
      timeZone: params.appointment.timezone,
    },
    extendedProperties: {
      private: {
        nedvix_crm_event_id: params.appointment.id,
        nedvix_sync_origin: "crm",
      },
    },
  };

  if (cfg.auto_meet_link && !params.appointment.external_calendar_event_id) {
    body.conferenceData = {
      createRequest: {
        requestId: `nedvix-${params.appointment.id}`,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    };
  }

  const existingId = params.appointment.external_calendar_event_id;
  const endpoint = existingId
    ? `${GCAL_API}/calendars/${encodeURIComponent(targetCalendarId)}/events/${encodeURIComponent(existingId)}`
    : `${GCAL_API}/calendars/${encodeURIComponent(targetCalendarId)}/events?conferenceDataVersion=${cfg.auto_meet_link ? 1 : 0}`;

  const res = await fetch(endpoint, {
    method: existingId ? "PATCH" : "POST",
    headers: {
      Authorization: `Bearer ${tokenRes.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

  const json = (await res.json().catch(() => null)) as {
    id?: string;
    hangoutLink?: string;
    error?: { message?: string };
  } | null;

  if (!res.ok || !json?.id) {
    return {
      ok: false,
      error: json?.error?.message || `Google Calendar sync HTTP ${res.status}`,
    };
  }

  const meetLink = json.hangoutLink ?? params.appointment.meeting_link ?? undefined;
  await Promise.all([
    params.admin
      .from("calendar_events")
      .update({
        external_calendar_event_id: json.id,
        ...(meetLink && !params.appointment.meeting_link
          ? { meeting_link: meetLink }
          : {}),
      })
      .eq("id", params.appointment.id)
      .eq("account_id", params.accountId),
    params.admin.from("integration_sync_mappings").upsert(
      {
        account_id: params.accountId,
        provider: "google_calendar",
        entity_type: "calendar_event",
        entity_id: params.appointment.id,
        external_id: json.id,
        external_container_id: targetCalendarId,
        sync_origin: "crm",
        last_synced_at: new Date().toISOString(),
      },
      { onConflict: "account_id,provider,entity_type,entity_id" },
    ),
    params.admin
      .from("organization_integrations")
      .update({
        last_successful_event_at: new Date().toISOString(),
        last_error: null,
      })
      .eq("account_id", params.accountId)
      .eq("provider", "google_calendar"),
  ]);

  return { ok: true, externalEventId: json.id, meetLink };
}

export async function deleteGoogleCalendarEvent(params: {
  admin: SupabaseClient;
  accountId: string;
  appointmentId: string;
  externalEventId: string;
}): Promise<{ ok: boolean; error?: string }> {
  const { data: mapping } = await params.admin
    .from("integration_sync_mappings")
    .select("external_container_id")
    .eq("account_id", params.accountId)
    .eq("provider", "google_calendar")
    .eq("entity_type", "calendar_event")
    .eq("entity_id", params.appointmentId)
    .maybeSingle();

  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_calendar",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const calId = mapping?.external_container_id || "primary";
  const res = await fetch(
    `${GCAL_API}/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(params.externalEventId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenRes.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    return { ok: false, error: `Google Calendar delete HTTP ${res.status}` };
  }
  return { ok: true };
}

/**
 * Registers or renews a Google Calendar push notification watch channel
 * for two-way incremental sync.
 */
export async function registerGoogleCalendarWatch(params: {
  admin: SupabaseClient;
  accountId: string;
  calendarId?: string;
  webhookUrl: string;
}): Promise<{ ok: boolean; channelId?: string; error?: string }> {
  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_calendar",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const calendarId = params.calendarId || "primary";
  const channelId = `nedvix-cal-${crypto.randomUUID()}`;
  const rawChannelToken = crypto.randomBytes(24).toString("hex");
  const channelTokenHash = crypto
    .createHash("sha256")
    .update(rawChannelToken)
    .digest("hex");

  const res = await fetch(
    `${GCAL_API}/calendars/${encodeURIComponent(calendarId)}/events/watch`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: channelId,
        type: "web_hook",
        address: params.webhookUrl,
        token: `${params.accountId}:${rawChannelToken}`,
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  const json = (await res.json().catch(() => null)) as {
    resourceId?: string;
    expiration?: string;
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    return {
      ok: false,
      error: json?.error?.message || `Google Calendar watch HTTP ${res.status}`,
    };
  }

  const expirationAt = json?.expiration
    ? new Date(Number(json.expiration)).toISOString()
    : new Date(Date.now() + 6 * 24 * 3_600_000).toISOString();

  await params.admin.from("integration_calendar_watches").upsert(
    {
      account_id: params.accountId,
      calendar_id: calendarId,
      channel_id: channelId,
      resource_id: json?.resourceId ?? null,
      channel_token_hash: channelTokenHash,
      expiration_at: expirationAt,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "account_id,calendar_id" },
  );

  return { ok: true, channelId };
}

/**
 * Incrementally syncs changes from Google Calendar back into linked CRM
 * `calendar_events` using `syncToken` (with 410 Gone recovery).
 * Never touches unrelated external events or sends duplicate WhatsApp messages.
 */
export async function syncGoogleCalendarInbound(params: {
  admin: SupabaseClient;
  accountId: string;
  calendarId?: string;
}): Promise<{ ok: boolean; updated: number; cancelled: number; error?: string }> {
  const active = await isAccountActiveForBackground(params.accountId);
  if (!active) return { ok: false, updated: 0, cancelled: 0, error: "Organization restricted" };

  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_calendar",
  );
  if (!tokenRes.ok) return { ok: false, updated: 0, cancelled: 0, error: tokenRes.error };

  const calendarId = params.calendarId || "primary";
  const { data: watchRow } = await params.admin
    .from("integration_calendar_watches")
    .select("id, sync_token")
    .eq("account_id", params.accountId)
    .eq("calendar_id", calendarId)
    .maybeSingle();

  const fetchPage = async (syncToken?: string | null) => {
    const url = new URL(
      `${GCAL_API}/calendars/${encodeURIComponent(calendarId)}/events`,
    );
    if (syncToken) {
      url.searchParams.set("syncToken", syncToken);
    } else {
      url.searchParams.set(
        "timeMin",
        new Date(Date.now() - 7 * 24 * 3_600_000).toISOString(),
      );
    }
    url.searchParams.set("singleEvents", "false");
    url.searchParams.set("maxResults", "100");
    return fetch(url.toString(), {
      headers: { Authorization: `Bearer ${tokenRes.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
  };

  let res = await fetchPage(watchRow?.sync_token);
  if (res.status === 410) {
    // Expired sync token recovery
    res = await fetchPage(null);
  }
  const json = (await res.json().catch(() => null)) as {
    items?: Array<{
      id: string;
      status?: string;
      summary?: string;
      description?: string;
      start?: { dateTime?: string };
      end?: { dateTime?: string };
      hangoutLink?: string;
      extendedProperties?: { private?: { nedvix_crm_event_id?: string } };
    }>;
    nextSyncToken?: string;
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    return {
      ok: false,
      updated: 0,
      cancelled: 0,
      error: json?.error?.message || `Google Calendar list HTTP ${res.status}`,
    };
  }

  let updated = 0;
  let cancelled = 0;

  for (const item of json?.items ?? []) {
    if (!item.id) continue;
    const crmIdHint = item.extendedProperties?.private?.nedvix_crm_event_id;
    const query = params.admin
      .from("calendar_events")
      .select("id, title, start_at, end_at, status, meeting_link")
      .eq("account_id", params.accountId);

    const { data: existing } = crmIdHint
      ? await query.eq("id", crmIdHint).maybeSingle()
      : await query.eq("external_calendar_event_id", item.id).maybeSingle();

    // Never import or modify unrelated external calendar events
    if (!existing) continue;

    if (item.status === "cancelled") {
      if (existing.status !== "cancelled") {
        await params.admin
          .from("calendar_events")
          .update({
            status: "cancelled",
            cancellation_reason: "Cancelled in Google Calendar",
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id)
          .eq("account_id", params.accountId);
        cancelled += 1;
      }
      continue;
    }

    const nextStart = item.start?.dateTime
      ? new Date(item.start.dateTime).toISOString()
      : existing.start_at;
    const nextEnd = item.end?.dateTime
      ? new Date(item.end.dateTime).toISOString()
      : existing.end_at;
    const nextTitle = item.summary ?? existing.title;
    const nextMeet = item.hangoutLink ?? existing.meeting_link;

    const changed =
      nextStart !== existing.start_at ||
      nextEnd !== existing.end_at ||
      nextTitle !== existing.title ||
      nextMeet !== existing.meeting_link;

    if (changed) {
      await params.admin
        .from("calendar_events")
        .update({
          title: nextTitle,
          start_at: nextStart,
          end_at: nextEnd,
          meeting_link: nextMeet,
          external_calendar_event_id: item.id,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existing.id)
        .eq("account_id", params.accountId);
      updated += 1;
    }
  }

  if (json?.nextSyncToken && watchRow?.id) {
    await params.admin
      .from("integration_calendar_watches")
      .update({
        sync_token: json.nextSyncToken,
        updated_at: new Date().toISOString(),
      })
      .eq("id", watchRow.id);
  }

  return { ok: true, updated, cancelled };
}
