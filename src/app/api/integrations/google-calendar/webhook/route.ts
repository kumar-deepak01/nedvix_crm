import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { syncGoogleCalendarInbound } from "@/lib/integrations/google-calendar/service";

export async function POST(request: Request) {
  const channelId = request.headers.get("x-goog-channel-id") || "";
  const resourceState = request.headers.get("x-goog-resource-state") || "";
  const channelToken = request.headers.get("x-goog-channel-token") || "";

  if (!channelId || !channelToken.includes(":")) {
    return NextResponse.json({ error: "Invalid Google Calendar channel headers" }, { status: 400 });
  }

  const [accountId, rawToken] = channelToken.split(":", 2);
  if (!accountId || !rawToken) {
    return NextResponse.json({ error: "Invalid channel token" }, { status: 401 });
  }

  const admin = supabaseAdmin();
  const { data: watch } = await admin
    .from("integration_calendar_watches")
    .select("account_id, calendar_id, channel_id, channel_token_hash")
    .eq("channel_id", channelId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (!watch) {
    return NextResponse.json({ error: "Unknown watch channel" }, { status: 404 });
  }

  const expectedHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  if (
    expectedHash.length !== watch.channel_token_hash.length ||
    !crypto.timingSafeEqual(
      Buffer.from(expectedHash, "utf8"),
      Buffer.from(watch.channel_token_hash, "utf8"),
    )
  ) {
    return NextResponse.json({ error: "Channel token mismatch" }, { status: 401 });
  }

  if (resourceState === "sync") {
    return NextResponse.json({ ok: true, synced: false });
  }

  const res = await syncGoogleCalendarInbound({
    admin,
    accountId: watch.account_id,
    calendarId: watch.calendar_id,
  });

  return NextResponse.json(res);
}
