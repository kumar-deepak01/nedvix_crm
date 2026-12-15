import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { calendarErrorResponse, getEventById } from "@/lib/calendar/service";
import { retryAppointmentNotification } from "@/lib/calendar/notifications";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  let ctx;
  try {
    ctx = await requireRole("agent");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const outcome = await retryAppointmentNotification(ctx, id, getEventById);
    return NextResponse.json({ notification: outcome });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
