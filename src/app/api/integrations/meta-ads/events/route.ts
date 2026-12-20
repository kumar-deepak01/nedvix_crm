import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { deliverQueuedMetaEventById } from "@/lib/integrations/meta-ads/delivery";

function resolveDateRange(range: string, fromParam: string | null, toParam: string | null) {
  const now = new Date();
  if (range === "custom" && fromParam && toParam) {
    const fromDate = new Date(fromParam);
    const toDate = new Date(toParam);
    if (!Number.isNaN(fromDate.getTime()) && !Number.isNaN(toDate.getTime())) {
      return { fromIso: fromDate.toISOString(), toIso: toDate.toISOString() };
    }
  }
  const days = range === "today" ? 1 : range === "30d" ? 30 : 7;
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { fromIso: from.toISOString(), toIso: now.toISOString() };
}

export async function GET(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const { searchParams } = new URL(request.url);
    const range = searchParams.get("range") || "7d";
    const { fromIso, toIso } = resolveDateRange(
      range,
      searchParams.get("from"),
      searchParams.get("to"),
    );

    const [attrCountRes, eventsRes] = await Promise.all([
      ctx.supabase
        .from("whatsapp_ad_attributions")
        .select("id", { count: "exact", head: true })
        .eq("account_id", ctx.accountId)
        .gte("referral_at", fromIso)
        .lte("referral_at", toIso),
      ctx.supabase
        .from("integration_conversion_events")
        .select(
          "id, contact_id, deal_id, appointment_id, crm_milestone, meta_event_name, event_id, event_time, status, attempts, meta_events_received, last_error, sent_at",
        )
        .eq("account_id", ctx.accountId)
        .eq("provider", "meta_ads")
        .gte("event_time", fromIso)
        .lte("event_time", toIso)
        .order("event_time", { ascending: false })
        .limit(50),
    ]);

    const events = eventsRes.data ?? [];
    const summary = {
      attributedEnquiries: attrCountRes.count ?? 0,
      qualifiedLeads: events.filter((e) => e.crm_milestone === "qualified_lead").length,
      demoBookings: events.filter((e) => e.crm_milestone === "demo_booked").length,
      conversionsSent: events.filter((e) =>
        ["sent", "accepted"].includes(e.status),
      ).length,
      acceptedByMeta: events.filter((e) => e.status === "accepted").length,
      failedEvents: events.filter((e) => e.status === "failed").length,
      pendingEvents: events.filter((e) =>
        ["pending", "retry_scheduled"].includes(e.status),
      ).length,
    };

    const logs = events.slice(0, 25).map((ev) => ({
      id: ev.id,
      leadRef: ev.deal_id
        ? `Deal #${ev.deal_id.slice(0, 8)}`
        : ev.contact_id
          ? `Lead #${ev.contact_id.slice(0, 8)}`
          : "CRM Lead",
      crmMilestone: ev.crm_milestone,
      metaEventName: ev.meta_event_name,
      eventId: ev.event_id,
      eventTime: ev.event_time,
      status: ev.status,
      attempts: ev.attempts,
      lastError: ev.last_error,
      sentAt: ev.sent_at,
    }));

    return NextResponse.json({ summary, logs });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const retrySchema = z.object({
  eventRowId: z.string().uuid(),
});

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);
    const parsed = retrySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid eventRowId" }, { status: 400 });
    }

    const admin = supabaseAdmin();
    // Enforce tenant ownership before retrying
    const { data: row } = await admin
      .from("integration_conversion_events")
      .select("id, status")
      .eq("id", parsed.data.eventRowId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!row) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }

    const res = await deliverQueuedMetaEventById(admin, row.id, new Date());
    return NextResponse.json(res);
  } catch (err) {
    return toErrorResponse(err);
  }
}
