import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  calendarErrorResponse,
  getEventById,
  updateEvent,
} from "@/lib/calendar/service";
import {
  dispatchAppointmentNotification,
  type AppointmentNotificationTrigger,
} from "@/lib/calendar/notifications";
import type { UpdateCalendarEventInput } from "@/lib/calendar/types";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  let ctx;
  try {
    ctx = await requireRole("viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const result = await getEventById(ctx, id);
    return NextResponse.json(result);
  } catch (err) {
    return calendarErrorResponse(err);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  let ctx;
  try {
    ctx = await requireRole("agent");
  } catch (err) {
    return toErrorResponse(err);
  }

  const body = (await request.json().catch(() => null)) as
    | (UpdateCalendarEventInput & { send_whatsapp_confirmation?: boolean })
    | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const { event: before } = await getEventById(ctx, id);
    const event = await updateEvent(ctx, id, body);

    let triggerType: AppointmentNotificationTrigger | null = null;
    if (body.status === "cancelled" && before.status !== "cancelled") {
      triggerType = "appointment.cancelled";
    } else if (body.status === "completed" && before.status !== "completed") {
      triggerType = "appointment.completed";
    } else if (body.status === "no_show" && before.status !== "no_show") {
      triggerType = "appointment.no_show";
    } else if (
      (body.start_at !== undefined && body.start_at !== before.start_at) ||
      (body.end_at !== undefined && body.end_at !== before.end_at)
    ) {
      triggerType = "appointment.rescheduled";
    } else if (
      body.meeting_link !== undefined &&
      body.meeting_link !== before.meeting_link &&
      body.send_whatsapp_confirmation === true
    ) {
      triggerType = "appointment.meeting_link_updated";
    }

    const notification = triggerType
      ? await dispatchAppointmentNotification({
          ctx,
          event,
          triggerType,
          sendNotification: body.send_whatsapp_confirmation,
          previousStartAt: before.start_at,
        }).catch(() => null)
      : null;

    return NextResponse.json({ event, notification });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
