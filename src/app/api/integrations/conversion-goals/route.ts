import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { CRM_MILESTONES } from "@/lib/integrations/meta-ads/types";
import { INDUSTRY_GOAL_TEMPLATES } from "@/lib/integrations/conversion-engine/templates";

const goalPayloadSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(2).max(120),
  description: z.string().max(500).optional().default(""),
  industry_template: z.string().max(64).nullable().optional(),
  is_enabled: z.boolean().optional().default(true),
  mode: z.enum(["automatic", "approval_required"]).optional().default("automatic"),
  required_fields: z.array(z.string().max(64)).max(20).optional().default([]),
  required_intent: z.string().max(120).optional().default(""),
  keywords: z.array(z.string().max(100)).max(50).optional().default([]),
  excluded_phrases: z.array(z.string().max(100)).max(30).optional().default([]),
  negative_phrases: z.array(z.string().max(100)).max(30).optional().default([]),
  min_confidence: z.number().min(0).max(1).optional().default(0.7),
  target_pipeline_id: z.string().uuid().nullable().optional(),
  target_stage_id: z.string().uuid().nullable().optional(),
  target_temperature: z
    .enum(["hot", "warm", "cold", "unclassified"])
    .nullable()
    .optional(),
  score_delta: z.number().int().min(-100).max(100).optional().default(0),
  crm_milestone: z.enum(CRM_MILESTONES).optional().default("qualified_lead"),
  conversion_eligible: z.boolean().optional().default(true),
  allow_requalification: z.boolean().optional().default(false),
});

const applyTemplateSchema = z.object({
  action: z.literal("apply_template"),
  templateId: z.string().min(1).max(64),
  target_pipeline_id: z.string().uuid().nullable().optional(),
  target_stage_id: z.string().uuid().nullable().optional(),
});

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

export async function GET() {
  try {
    const ctx = await requireRole("admin");
    const { data, error } = await ctx.supabase
      .from("conversation_goals")
      .select("*")
      .eq("account_id", ctx.accountId)
      .order("created_at", { ascending: true });

    if (error && error.code !== "42P01" && error.code !== "PGRST205") {
      return NextResponse.json({ error: "Failed to load goals" }, { status: 500 });
    }

    return NextResponse.json({
      goals: data ?? [],
      templates: INDUSTRY_GOAL_TEMPLATES,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);

    // Apply an industry template safely without overwriting existing goals
    if (raw && typeof raw === "object" && raw.action === "apply_template") {
      const parsedTpl = applyTemplateSchema.safeParse(raw);
      if (!parsedTpl.success) {
        return NextResponse.json({ error: "Invalid template request" }, { status: 400 });
      }
      const tpl = INDUSTRY_GOAL_TEMPLATES.find(
        (t) => t.id === parsedTpl.data.templateId,
      );
      if (!tpl) {
        return NextResponse.json({ error: "Template not found" }, { status: 404 });
      }

      const rows = tpl.goals.map((g) => ({
        account_id: ctx.accountId,
        name: g.name,
        slug: g.slug,
        industry_template: tpl.id,
        description: g.description,
        is_enabled: true,
        mode: g.mode,
        required_fields: g.required_fields,
        required_intent: g.required_intent,
        keywords: g.keywords,
        excluded_phrases: g.excluded_phrases,
        negative_phrases: g.negative_phrases,
        min_confidence: g.min_confidence,
        target_pipeline_id: parsedTpl.data.target_pipeline_id ?? null,
        target_stage_id: parsedTpl.data.target_stage_id ?? null,
        target_temperature: g.target_temperature,
        score_delta: g.score_delta,
        crm_milestone: g.crm_milestone,
        conversion_eligible: g.conversion_eligible,
        created_by: ctx.userId,
      }));

      const { data: inserted, error } = await ctx.supabase
        .from("conversation_goals")
        .upsert(rows, {
          onConflict: "account_id,slug",
          ignoreDuplicates: true,
        })
        .select("*");

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      return NextResponse.json({ applied: inserted?.length ?? 0, goals: inserted ?? [] });
    }

    const parsed = goalPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid goal payload" },
        { status: 400 },
      );
    }

    const g = parsed.data;
    // Verify pipeline & stage belong to ctx.accountId
    if (g.target_pipeline_id) {
      const { data: pipe } = await ctx.supabase
        .from("pipelines")
        .select("id")
        .eq("id", g.target_pipeline_id)
        .eq("account_id", ctx.accountId)
        .maybeSingle();
      if (!pipe) {
        return NextResponse.json({ error: "Invalid pipeline" }, { status: 400 });
      }
    }
    if (g.target_stage_id) {
      let stageQuery = ctx.supabase
        .from("pipeline_stages")
        .select("id, pipeline_id")
        .eq("id", g.target_stage_id)
        .eq("account_id", ctx.accountId);
      if (g.target_pipeline_id) {
        stageQuery = stageQuery.eq("pipeline_id", g.target_pipeline_id);
      }
      const { data: stage } = await stageQuery.maybeSingle();
      if (!stage) {
        return NextResponse.json(
          { error: "Selected stage does not belong to the selected pipeline or organization" },
          { status: 400 },
        );
      }
    }

    const slug = `${toSlug(g.name)}-${Date.now().toString(36).slice(-4)}`;
    const { data, error } = await ctx.supabase
      .from("conversation_goals")
      .insert({
        account_id: ctx.accountId,
        name: g.name,
        slug,
        industry_template: g.industry_template ?? "custom",
        description: g.description,
        is_enabled: g.is_enabled,
        mode: g.mode,
        required_fields: g.required_fields,
        required_intent: g.required_intent,
        keywords: g.keywords,
        excluded_phrases: g.excluded_phrases,
        negative_phrases: g.negative_phrases,
        min_confidence: g.min_confidence,
        target_pipeline_id: g.target_pipeline_id ?? null,
        target_stage_id: g.target_stage_id ?? null,
        target_temperature: g.target_temperature ?? null,
        score_delta: g.score_delta,
        crm_milestone: g.crm_milestone,
        conversion_eligible: g.conversion_eligible,
        allow_requalification: g.allow_requalification,
        created_by: ctx.userId,
      })
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ goal: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);
    const parsed = goalPayloadSchema.partial().extend({ id: z.string().uuid() }).safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid goal update" }, { status: 400 });
    }

    const { id, ...rest } = parsed.data;
    const { data, error } = await ctx.supabase
      .from("conversation_goals")
      .update({ ...rest, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ goal: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing goal id" }, { status: 400 });
    }

    const { error } = await ctx.supabase
      .from("conversation_goals")
      .delete()
      .eq("id", id)
      .eq("account_id", ctx.accountId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
