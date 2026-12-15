import { NextResponse } from "next/server";
import { requireModule, toErrorResponse } from "@/lib/auth/account";
import {
  calendarErrorResponse,
  createEventWithPolicy,
  listEvents,
} from "@/lib/calendar/service";
import { dispatchAppointmentNotification } from "@/lib/calendar/notifications";
import { isValidEventPriority, isValidEventStatus } from "@/lib/calendar/validation";
import type { CreateCalendarEventInput } from "@/lib/calendar/types";

export async function GET(request: Request) {
  let ctx;
  try {
    ctx = await requireModule("calendar", "viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const { searchParams } = new URL(request.url);
    const start = searchParams.get("start");
    const end = searchParams.get("end");
    if (!start || !end) {
      return NextResponse.json(
        { error: "start and end query parameters are required." },
        { status: 400 },
      );
    }

    const statusParam = searchParams.get("status");
    const priorityParam = searchParams.get("priority");
    const visibilityParam = searchParams.get("visibility");

    const events = await listEvents(ctx, {
      start,
      end,
      event_type_id: searchParams.get("event_type_id") || undefined,
      status: statusParam && isValidEventStatus(statusParam) ? statusParam : undefined,
      assigned_user_id: searchParams.get("assigned_user_id") || undefined,
      priority:
        priorityParam && isValidEventPriority(priorityParam) ? priorityParam : undefined,
      contact_id: searchParams.get("contact_id") || undefined,
      search: searchParams.get("search") || undefined,
      visibility: visibilityParam === "org" ? "org" : "my",
    });

    return NextResponse.json({ events });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}

export async function POST(request: Request) {
  let ctx;
  try {
    ctx = await requireModule("calendar", "agent");
  } catch (err) {
    return toErrorResponse(err);
  }

  const body = (await request.json().catch(() => null)) as
    | (CreateCalendarEventInput & {
        send_whatsapp_confirmation?: boolean;
        notification_template_id?: string | null;
      })
    | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const result = await createEventWithPolicy(ctx, body);

    const notification = await dispatchAppointmentNotification({
      ctx,
      event: result.event,
      triggerType: "appointment.created",
      sendNotification: body.send_whatsapp_confirmation,
      templateIdOverride: body.notification_template_id,
    }).catch((err) => ({
      status: "failed" as const,
      message: `Appointment scheduled, but WhatsApp confirmation failed: ${err instanceof Error ? err.message : "Unknown error"}`,
    }));

    return NextResponse.json(
      {
        event: result.event,
        overlap_count: result.overlap_count,
        overlap_warning: result.overlap_warning,
        notification,
      },
      { status: 201 },
    );
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
