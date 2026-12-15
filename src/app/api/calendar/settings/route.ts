import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  calendarErrorResponse,
  getBookingSettings,
  updateBookingSettings,
} from "@/lib/calendar/service";

export async function GET() {
  let ctx;
  try {
    ctx = await requireRole("viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const settings = await getBookingSettings(ctx);
    return NextResponse.json({ settings });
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

  const body = (await request.json().catch(() => null)) as {
    allow_overlapping?: boolean;
    max_simultaneous?: number | null;
    show_overlap_warning?: boolean;
  } | null;

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const result = await updateBookingSettings(ctx, body);
    return NextResponse.json(result);
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
