import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { calendarErrorResponse, getSummaryStats } from "@/lib/calendar/service";

export async function GET(request: Request) {
  let ctx;
  try {
    ctx = await requireRole("viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const { searchParams } = new URL(request.url);
    const timeZone = searchParams.get("tz") || "UTC";
    const stats = await getSummaryStats(ctx, { timeZone });
    return NextResponse.json({ stats });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
