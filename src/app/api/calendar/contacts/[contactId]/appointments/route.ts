import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  calendarErrorResponse,
  listContactAppointments,
} from "@/lib/calendar/service";

export async function GET(
  _request: Request,
  context: { params: Promise<{ contactId: string }> },
) {
  const { contactId } = await context.params;
  let ctx;
  try {
    ctx = await requireRole("viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const appointments = await listContactAppointments(ctx, contactId);
    return NextResponse.json({ appointments });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
