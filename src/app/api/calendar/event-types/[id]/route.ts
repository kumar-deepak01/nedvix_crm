import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { calendarErrorResponse, updateEventType } from "@/lib/calendar/service";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  let ctx;
  try {
    ctx = await requireRole("admin");
  } catch (err) {
    return toErrorResponse(err);
  }

  const body = (await request.json().catch(() => null)) as {
    name?: string;
    color?: string;
    icon?: string;
    default_duration_minutes?: number;
    blocks_availability?: boolean;
    is_active?: boolean;
  } | null;

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const eventType = await updateEventType(ctx, id, body);
    return NextResponse.json({ eventType });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
