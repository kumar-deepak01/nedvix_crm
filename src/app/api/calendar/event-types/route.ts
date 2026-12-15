import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  calendarErrorResponse,
  createEventType,
  listEventTypes,
} from "@/lib/calendar/service";

export async function GET(request: Request) {
  let ctx;
  try {
    ctx = await requireRole("viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    const { searchParams } = new URL(request.url);
    const includeInactive = searchParams.get("include_inactive") === "1";
    const eventTypes = await listEventTypes(ctx, { includeInactive });
    return NextResponse.json({ eventTypes });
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
    color?: string;
    icon?: string;
    default_duration_minutes?: number;
    blocks_availability?: boolean;
  } | null;

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const eventType = await createEventType(ctx, {
      name: body.name ?? "",
      color: body.color,
      icon: body.icon,
      default_duration_minutes: body.default_duration_minutes,
      blocks_availability: body.blocks_availability,
    });
    return NextResponse.json({ eventType }, { status: 201 });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
