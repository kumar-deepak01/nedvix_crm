import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { calendarErrorResponse, CalendarValidationError } from "@/lib/calendar/service";
import {
  APPOINTMENT_NOTIFICATION_TRIGGERS,
  isCustomerServiceWindowOpen,
  listAppointmentTemplatesAndRules,
  type AppointmentNotificationTrigger,
} from "@/lib/calendar/notifications";
import { requireWorkspaceWhatsAppToken } from "@/lib/whatsapp/require-token";
import { supabaseAdmin } from "@/lib/flows/admin-client";

export async function GET(request: Request) {
  let ctx;
  try {
    ctx = await requireRole("viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const { searchParams } = new URL(request.url);
    const contactId = searchParams.get("contact_id")?.trim() || null;

    const [{ templates, rules }, logsRes] = await Promise.all([
      listAppointmentTemplatesAndRules(ctx),
      ctx.supabase
        .from("appointment_notification_logs")
        .select(
          "id, event_id, contact_id, conversation_id, trigger_type, template_id, status, whatsapp_message_id, rendered_body, attempt_count, error_code, error_message, sent_at, delivered_at, read_at, created_at",
        )
        .eq("account_id", ctx.accountId)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

    let db = ctx.supabase;
    try {
      db = supabaseAdmin();
    } catch {
      // Test fallback
    }

    const creds = await requireWorkspaceWhatsAppToken(ctx.accountId, db, {
      requirePhoneNumberId: true,
    });

    let windowOpen = false;
    let lastInboundAt: string | null = null;
    if (contactId) {
      const { data: convRows } = await db
        .from("conversations")
        .select("last_inbound_at")
        .eq("account_id", ctx.accountId)
        .eq("contact_id", contactId)
        .order("last_message_at", { ascending: false })
        .limit(1);
      lastInboundAt =
        (convRows as Array<{ last_inbound_at: string | null }> | null)?.[0]
          ?.last_inbound_at ?? null;
      windowOpen = isCustomerServiceWindowOpen(lastInboundAt);
    }

    return NextResponse.json({
      templates,
      rules,
      logs: logsRes.data ?? [],
      whatsapp: {
        connected: Boolean(creds),
        phone_number_id: creds?.phoneNumberId ?? null,
        window_open: windowOpen,
        last_inbound_at: lastInboundAt,
      },
    });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}

export async function POST(request: Request) {
  let ctx;
  try {
    ctx = await requireRole("admin");
  } catch (err) {
    return toErrorResponse(err);
  }

  const body = (await request.json().catch(() => null)) as {
    name?: string;
    description?: string | null;
    trigger_type?: AppointmentNotificationTrigger;
    event_type_id?: string | null;
    body?: string;
    is_active?: boolean;
    is_default?: boolean;
  } | null;

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const name = body.name?.trim();
    const tplBody = body.body?.trim();
    if (!name || !tplBody) {
      throw new CalendarValidationError("Template name and message body are required.");
    }
    const triggerType = body.trigger_type ?? "appointment.created";
    if (!APPOINTMENT_NOTIFICATION_TRIGGERS.includes(triggerType)) {
      throw new CalendarValidationError("Invalid notification trigger type.");
    }

    if (body.is_default) {
      await ctx.supabase
        .from("appointment_message_templates")
        .update({ is_default: false })
        .eq("account_id", ctx.accountId)
        .eq("trigger_type", triggerType);
    }

    const { data, error } = await ctx.supabase
      .from("appointment_message_templates")
      .insert({
        account_id: ctx.accountId,
        name,
        description: body.description?.trim() || null,
        trigger_type: triggerType,
        event_type_id: body.event_type_id || null,
        body: tplBody,
        is_active: body.is_active ?? true,
        is_default: Boolean(body.is_default),
        created_by: ctx.userId,
        updated_by: ctx.userId,
      })
      .select(
        "id, account_id, name, description, trigger_type, event_type_id, body, is_active, is_default, created_at, updated_at",
      )
      .single();

    if (error) {
      throw new Error(`Failed to create template: ${error.message}`);
    }

    return NextResponse.json({ template: data }, { status: 201 });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  let ctx;
  try {
    ctx = await requireRole("admin");
  } catch (err) {
    return toErrorResponse(err);
  }

  const body = (await request.json().catch(() => null)) as
    | {
        kind: "template";
        id: string;
        name?: string;
        description?: string | null;
        trigger_type?: AppointmentNotificationTrigger;
        event_type_id?: string | null;
        body?: string;
        is_active?: boolean;
        is_default?: boolean;
      }
    | {
        kind: "rule";
        trigger_type: AppointmentNotificationTrigger;
        is_enabled?: boolean;
        default_send_on_schedule?: boolean;
        template_id?: string | null;
        fallback_meta_template_name?: string | null;
        fallback_meta_template_language?: string | null;
        auto_include_meeting_link?: boolean;
      }
    | null;

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    if (body.kind === "template") {
      const patch: Record<string, unknown> = { updated_by: ctx.userId };
      if (body.name !== undefined) {
        if (!body.name.trim()) throw new CalendarValidationError("Template name cannot be empty.");
        patch.name = body.name.trim();
      }
      if (body.description !== undefined) patch.description = body.description?.trim() || null;
      if (body.body !== undefined) {
        if (!body.body.trim()) throw new CalendarValidationError("Template body cannot be empty.");
        patch.body = body.body.trim();
      }
      if (body.event_type_id !== undefined) patch.event_type_id = body.event_type_id || null;
      if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);
      if (body.is_default !== undefined) {
        patch.is_default = Boolean(body.is_default);
        if (body.is_default && body.trigger_type) {
          await ctx.supabase
            .from("appointment_message_templates")
            .update({ is_default: false })
            .eq("account_id", ctx.accountId)
            .eq("trigger_type", body.trigger_type);
        }
      }

      const { data, error } = await ctx.supabase
        .from("appointment_message_templates")
        .update(patch)
        .eq("id", body.id)
        .eq("account_id", ctx.accountId)
        .select(
          "id, account_id, name, description, trigger_type, event_type_id, body, is_active, is_default, created_at, updated_at",
        )
        .single();

      if (error) throw new Error(`Failed to update template: ${error.message}`);
      return NextResponse.json({ template: data });
    }

    if (body.kind === "rule") {
      if (!APPOINTMENT_NOTIFICATION_TRIGGERS.includes(body.trigger_type)) {
        throw new CalendarValidationError("Invalid notification trigger type.");
      }

      const patch: Record<string, unknown> = {
        account_id: ctx.accountId,
        trigger_type: body.trigger_type,
        updated_by: ctx.userId,
      };
      if (body.is_enabled !== undefined) patch.is_enabled = Boolean(body.is_enabled);
      if (body.default_send_on_schedule !== undefined) {
        patch.default_send_on_schedule = Boolean(body.default_send_on_schedule);
      }
      if (body.template_id !== undefined) patch.template_id = body.template_id || null;
      if (body.fallback_meta_template_name !== undefined) {
        patch.fallback_meta_template_name = body.fallback_meta_template_name?.trim() || null;
      }
      if (body.fallback_meta_template_language !== undefined) {
        patch.fallback_meta_template_language = body.fallback_meta_template_language?.trim() || "en_US";
      }
      if (body.auto_include_meeting_link !== undefined) {
        patch.auto_include_meeting_link = Boolean(body.auto_include_meeting_link);
      }

      const { data, error } = await ctx.supabase
        .from("appointment_notification_rules")
        .upsert(patch, { onConflict: "account_id,trigger_type" })
        .select(
          "id, account_id, trigger_type, is_enabled, default_send_on_schedule, template_id, fallback_meta_template_name, fallback_meta_template_language, updated_at",
        )
        .single();

      if (error) throw new Error(`Failed to update rule: ${error.message}`);
      return NextResponse.json({ rule: data });
    }

    throw new CalendarValidationError("Unknown update kind.");
  } catch (err) {
    return calendarErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  let ctx;
  try {
    ctx = await requireRole("admin");
  } catch (err) {
    return toErrorResponse(err);
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Template id is required." }, { status: 400 });
  }

  try {
    const { error } = await ctx.supabase
      .from("appointment_message_templates")
      .delete()
      .eq("id", id)
      .eq("account_id", ctx.accountId);
    if (error) throw new Error(`Failed to delete template: ${error.message}`);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
