import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  simulateIntegrationAutomation,
  type IntegrationAutomationRule,
} from "@/lib/integrations/core/automations";

const automationSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(2).max(120),
  is_enabled: z.boolean().optional().default(false),
  trigger_event: z.string().min(2).max(80),
  conditions: z.record(z.string(), z.unknown()).optional().default({}),
  actions: z
    .array(
      z.object({
        provider: z.string().min(2).max(64),
        action: z.string().min(2).max(80),
        config: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .min(1)
    .max(5),
  delay_minutes: z.number().int().min(0).max(10080).optional().default(0),
  require_approval: z.boolean().optional().default(false),
});

export async function GET() {
  try {
    const ctx = await requireRole("admin");
    const { data, error } = await ctx.supabase
      .from("integration_automations")
      .select("*")
      .eq("account_id", ctx.accountId)
      .order("created_at", { ascending: true });

    if (error && error.code !== "42P01" && error.code !== "PGRST205") {
      return NextResponse.json({ error: "Failed to load automations" }, { status: 500 });
    }
    return NextResponse.json({ automations: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);

    if (raw && typeof raw === "object" && raw.action === "simulate") {
      const { data: rules } = await ctx.supabase
        .from("integration_automations")
        .select("*")
        .eq("account_id", ctx.accountId);

      const simulation = simulateIntegrationAutomation({
        rules: (rules ?? []) as IntegrationAutomationRule[],
        triggerEvent: String(raw.trigger_event ?? "lead.created"),
        pipelineId: typeof raw.pipeline_id === "string" ? raw.pipeline_id : null,
        stageId: typeof raw.stage_id === "string" ? raw.stage_id : null,
        leadTemperature:
          typeof raw.lead_temperature === "string" ? raw.lead_temperature : null,
      });
      return NextResponse.json({ simulation });
    }

    const parsed = automationSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid automation payload" },
        { status: 400 },
      );
    }

    const a = parsed.data;
    const { data, error } = await ctx.supabase
      .from("integration_automations")
      .insert({
        account_id: ctx.accountId,
        name: a.name,
        is_enabled: a.is_enabled,
        trigger_event: a.trigger_event,
        conditions: a.conditions,
        actions: a.actions,
        delay_minutes: a.delay_minutes,
        require_approval: a.require_approval,
      })
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ automation: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);
    const parsed = automationSchema
      .partial()
      .extend({ id: z.string().uuid() })
      .safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid update" }, { status: 400 });
    }

    const { id, ...rest } = parsed.data;
    const { data, error } = await ctx.supabase
      .from("integration_automations")
      .update({ ...rest, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ automation: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

    const { error } = await ctx.supabase
      .from("integration_automations")
      .delete()
      .eq("id", id)
      .eq("account_id", ctx.accountId);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
