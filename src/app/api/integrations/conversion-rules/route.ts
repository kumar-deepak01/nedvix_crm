import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  evaluateConversationGoals,
  type ConversationGoalRow,
} from "@/lib/integrations/conversion-engine/goals";
import {
  buildSanitizedMetaPreview,
  evaluateConversionRuleMatch,
  type ConversionRuleRow,
} from "@/lib/integrations/conversion-engine/engine";
import { CRM_MILESTONES, type CrmMilestone } from "@/lib/integrations/meta-ads/types";

const ruleSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(2).max(120),
  is_enabled: z.boolean().optional().default(true),
  source_type: z.enum([
    "ai_goal",
    "rule_qualification",
    "pipeline_stage",
    "appointment_confirmed",
    "appointment_completed",
    "verified_payment",
    "deal_won",
    "manual_qualification",
  ]),
  goal_id: z.string().uuid().nullable().optional(),
  pipeline_id: z.string().uuid().nullable().optional(),
  stage_id: z.string().uuid().nullable().optional(),
  conditions: z.record(z.string(), z.unknown()).optional().default({}),
  provider: z.string().max(64).optional().default("meta_ads"),
  provider_event_name: z
    .enum(["LeadSubmitted", "QualifiedLead", "Purchase"])
    .optional()
    .default("QualifiedLead"),
  delivery_mode: z
    .enum(["automatic", "require_approval", "disabled"])
    .optional()
    .default("automatic"),
});

const simulateSchema = z.object({
  action: z.literal("simulate"),
  messages: z.array(z.string().max(1000)).min(1).max(20),
  milestone: z.enum(CRM_MILESTONES).optional().default("demo_requested"),
  ruleId: z.string().uuid().optional(),
  hasValidAttribution: z.boolean().optional().default(true),
});

export async function GET() {
  try {
    const ctx = await requireRole("admin");
    const { data, error } = await ctx.supabase
      .from("conversion_rules")
      .select("*")
      .eq("account_id", ctx.accountId)
      .order("created_at", { ascending: true });

    if (error && error.code !== "42P01" && error.code !== "PGRST205") {
      return NextResponse.json({ error: "Failed to load rules" }, { status: 500 });
    }
    return NextResponse.json({ rules: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);

    // Dry-run Test Rule Simulator (never mutates deals or sends external events)
    if (raw && typeof raw === "object" && raw.action === "simulate") {
      const simParsed = simulateSchema.safeParse(raw);
      if (!simParsed.success) {
        return NextResponse.json({ error: "Invalid simulation input" }, { status: 400 });
      }

      const [goalsRes, rulesRes] = await Promise.all([
        ctx.supabase
          .from("conversation_goals")
          .select("*")
          .eq("account_id", ctx.accountId)
          .eq("is_enabled", true),
        ctx.supabase
          .from("conversion_rules")
          .select("*")
          .eq("account_id", ctx.accountId),
      ]);

      const goals = (goalsRes.data ?? []) as ConversationGoalRow[];
      const latestMessage =
        simParsed.data.messages[simParsed.data.messages.length - 1] ?? "";
      const evalRes = evaluateConversationGoals({
        goals,
        latestMessage,
        conversationMessages: simParsed.data.messages,
      });

      const rules = (rulesRes.data ?? []) as ConversionRuleRow[];
      const targetRule = simParsed.data.ruleId
        ? rules.find((r) => r.id === simParsed.data.ruleId)
        : rules[0];

      const matchedGoal = evalRes.matches.find((m) => m.matched);
      const ruleOutcome = targetRule
        ? evaluateConversionRuleMatch({
            rule: targetRule,
            sourceType: targetRule.source_type,
            goalId: matchedGoal?.goal.id ?? null,
            confidence: matchedGoal?.confidence ?? 0.8,
            hasValidAttribution: simParsed.data.hasValidAttribution,
          })
        : null;

      const preview = buildSanitizedMetaPreview({
        milestone: (matchedGoal?.goal.crm_milestone ??
          simParsed.data.milestone) as CrmMilestone,
        wabaId: "<configured_waba_id>",
        datasetId: "<configured_dataset_id>",
      });

      return NextResponse.json({
        simulation: {
          extractedFields: evalRes.extractedFields,
          goalMatches: evalRes.matches.map((m) => ({
            goalName: m.goal.name,
            matched: m.matched,
            confidence: m.confidence,
            missingFields: m.missingFields,
            reason: m.reason,
          })),
          ruleOutcome,
          metaPayloadPreview: preview,
        },
      });
    }

    const parsed = ruleSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid rule payload" },
        { status: 400 },
      );
    }

    const r = parsed.data;
    const { data, error } = await ctx.supabase
      .from("conversion_rules")
      .insert({
        account_id: ctx.accountId,
        name: r.name,
        is_enabled: r.is_enabled,
        source_type: r.source_type,
        goal_id: r.goal_id ?? null,
        pipeline_id: r.pipeline_id ?? null,
        stage_id: r.stage_id ?? null,
        conditions: r.conditions,
        provider: r.provider,
        provider_event_name: r.provider_event_name,
        delivery_mode: r.delivery_mode,
      })
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ rule: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);
    const parsed = ruleSchema
      .partial()
      .extend({ id: z.string().uuid() })
      .safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid rule update" }, { status: 400 });
    }

    const { id, ...rest } = parsed.data;
    const { data, error } = await ctx.supabase
      .from("conversion_rules")
      .update({ ...rest, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ rule: data });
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
      return NextResponse.json({ error: "Missing rule id" }, { status: 400 });
    }

    const { error } = await ctx.supabase
      .from("conversion_rules")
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
