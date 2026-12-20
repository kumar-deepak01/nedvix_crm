import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { captureGoogleClickAttribution } from "@/lib/integrations/google-ads/service";

const attributionSchema = z.object({
  contact_id: z.string().uuid(),
  deal_id: z.string().uuid().optional().nullable(),
  gclid: z.string().max(255).optional().nullable(),
  gbraid: z.string().max(255).optional().nullable(),
  wbraid: z.string().max(255).optional().nullable(),
  landing_page_url: z.string().url().max(1000).optional().nullable(),
});

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("agent");
    const body = await request.json().catch(() => null);
    const parsed = attributionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const res = await captureGoogleClickAttribution({
      admin,
      accountId: ctx.accountId,
      contactId: parsed.data.contact_id,
      dealId: parsed.data.deal_id ?? null,
      gclid: parsed.data.gclid ?? null,
      gbraid: parsed.data.gbraid ?? null,
      wbraid: parsed.data.wbraid ?? null,
      landingPageUrl: parsed.data.landing_page_url ?? null,
    });

    return NextResponse.json(res, { status: res.captured ? 200 : 400 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
