import type { SupabaseClient } from "@supabase/supabase-js";
import { isSimpleGreetingOrAck } from "@/lib/pipelines/ai-classifier";
import { normalizeRuleText } from "@/lib/pipelines/rules-engine";
import type { CrmMilestone } from "@/lib/integrations/meta-ads/types";
import type { Deal, LeadTemperature } from "@/types";

export interface ConversationGoalRow {
  id: string;
  account_id: string;
  name: string;
  slug: string;
  industry_template: string | null;
  description: string;
  is_enabled: boolean;
  mode: "automatic" | "approval_required";
  required_fields: string[];
  required_intent: string;
  keywords: string[];
  excluded_phrases: string[];
  negative_phrases: string[];
  min_confidence: number;
  target_pipeline_id: string | null;
  target_stage_id: string | null;
  target_temperature: LeadTemperature | null;
  score_delta: number;
  crm_milestone: CrmMilestone;
  conversion_eligible: boolean;
  allow_requalification: boolean;
}

export interface GoalEvaluationInput {
  goals: ConversationGoalRow[];
  latestMessage: string;
  conversationMessages: string[];
}

export interface EvaluatedGoalMatch {
  goal: ConversationGoalRow;
  matched: boolean;
  confidence: number;
  extractedFields: Record<string, string>;
  missingFields: string[];
  reason: string;
  evaluationSource: "rule" | "hybrid";
}

const DEFAULT_NEGATIVE_RE =
  /\b(not interested|no thanks|nahi chahiye|nahi karna|mat bhejo|stop messaging|cancel|unsubscribe|wrong number|galat number)\b/i;

const FIELD_EXTRACTORS: Record<string, RegExp[]> = {
  student_name: [
    /(?:my name is|i am|i'm|name\s*[:\-]|mera naam|naam)\s+([a-z][a-z\s]{1,30})/i,
  ],
  class: [
    /\b(class\s*(?:9|10|11|12)|(?:9|10|11|12)(?:th)?\s*(?:class|std|standard|grade)|dropper|repeater|12th\s*pass)\b/i,
  ],
  subject: [
    /\b(physics|chemistry|maths?|mathematics|biology|bio|jee|neet|pcm|pcb|science|english|commerce|accounts)\b/i,
  ],
  preferred_day: [
    /\b(today|tomorrow|kal|aaj|parso|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|weekend|\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?)\b/i,
  ],
  preferred_time: [
    /\b(\d{1,2}(?::\d{2})?\s*(?:am|pm)|morning|afternoon|evening|subah|shaam|dopahar|\d{1,2}\s*baje)\b/i,
  ],
  location: [
    /\b(delhi|mumbai|navi mumbai|kharghar|pune|bangalore|bengaluru|hyderabad|chennai|kolkata|noida|gurgaon|jaipur|sector\s*\d+|near\s+[a-z]{3,20})\b/i,
  ],
  budget: [
    /(?:budget|rs\.?|inr|₹|lakh|lac|crore|k)\s*[\d,.]+(?:\s*(?:k|lakh|lac|cr|crore))?/i,
  ],
  service: [
    /\b(seo|ads|meta ads|google ads|website|marketing|consultation|facial|haircut|bridal|makeup|spa|coaching|demo)\b/i,
  ],
};

/**
 * Extracts structured qualification fields across multi-message conversation
 * history (English, Hindi, Hinglish, common abbreviations).
 */
export function extractStructuredFields(
  messages: string[],
): Record<string, string> {
  const combined = messages.join(" \n ");
  const extracted: Record<string, string> = {};

  for (const [field, patterns] of Object.entries(FIELD_EXTRACTORS)) {
    for (const re of patterns) {
      const m = combined.match(re);
      if (m) {
        const val = (m[1] ?? m[0]).trim();
        if (val.length > 0 && val.length <= 60) {
          extracted[field] = val;
          break;
        }
      }
    }
  }

  return extracted;
}

/**
 * Deterministic + context-aware goal evaluator.
 * Treats customer messages strictly as untrusted data.
 * Never qualifies isolated numbers, simple greetings, or negative/cancelled intent.
 */
export function evaluateConversationGoals(
  input: GoalEvaluationInput,
): {
  matches: EvaluatedGoalMatch[];
  extractedFields: Record<string, string>;
} {
  const { goals, latestMessage, conversationMessages } = input;
  const trimmedLatest = latestMessage.trim();
  const extractedFields = extractStructuredFields(conversationMessages);

  // Isolated numbers or simple greetings/acks never complete a goal on their own
  if (
    !trimmedLatest ||
    /^\d+$/.test(trimmedLatest) ||
    isSimpleGreetingOrAck(trimmedLatest)
  ) {
    return {
      matches: goals.map((goal) => ({
        goal,
        matched: false,
        confidence: 0,
        extractedFields,
        missingFields: goal.required_fields,
        reason: "Ignored greeting, acknowledgement, or isolated number.",
        evaluationSource: "rule",
      })),
      extractedFields,
    };
  }

  const combinedNorm = normalizeRuleText(conversationMessages.join(" "));
  const latestNorm = normalizeRuleText(trimmedLatest);

  const matches: EvaluatedGoalMatch[] = goals.map((goal) => {
    if (!goal.is_enabled) {
      return {
        goal,
        matched: false,
        confidence: 0,
        extractedFields,
        missingFields: goal.required_fields,
        reason: "Goal is disabled.",
        evaluationSource: "rule",
      };
    }

    // Check negative intent on the latest message first
    const allNegatives = [...(goal.negative_phrases ?? [])].filter(Boolean);
    if (
      DEFAULT_NEGATIVE_RE.test(latestNorm) ||
      allNegatives.some((p) => latestNorm.includes(normalizeRuleText(p)))
    ) {
      return {
        goal,
        matched: false,
        confidence: 0,
        extractedFields,
        missingFields: goal.required_fields,
        reason: "Negative intent or cancellation detected.",
        evaluationSource: "rule",
      };
    }

    // Check excluded phrases
    const excluded = (goal.excluded_phrases ?? []).filter(Boolean);
    if (excluded.some((p) => latestNorm.includes(normalizeRuleText(p)))) {
      return {
        goal,
        matched: false,
        confidence: 0,
        extractedFields,
        missingFields: goal.required_fields,
        reason: "Excluded phrase matched.",
        evaluationSource: "rule",
      };
    }

    // Keyword / intent match across conversation context
    const keywords = (goal.keywords ?? []).filter(Boolean);
    const keywordHit =
      keywords.length === 0 ||
      keywords.some((kw) => combinedNorm.includes(normalizeRuleText(kw)));

    if (!keywordHit) {
      return {
        goal,
        matched: false,
        confidence: 0.2,
        extractedFields,
        missingFields: goal.required_fields,
        reason: "Required intent keywords not present in conversation.",
        evaluationSource: "hybrid",
      };
    }

    // Verify required structured fields
    const required = (goal.required_fields ?? []).filter(Boolean);
    const missingFields = required.filter((f) => !extractedFields[f]);
    if (missingFields.length > 0) {
      return {
        goal,
        matched: false,
        confidence: Math.max(0.35, 0.7 - missingFields.length * 0.1),
        extractedFields,
        missingFields,
        reason: `Missing required details: ${missingFields.join(", ")}.`,
        evaluationSource: "hybrid",
      };
    }

    const confidence = required.length > 0 ? 0.9 : 0.8;
    if (confidence < Number(goal.min_confidence ?? 0.7)) {
      return {
        goal,
        matched: false,
        confidence,
        extractedFields,
        missingFields: [],
        reason: `Confidence ${confidence} below minimum threshold ${goal.min_confidence}.`,
        evaluationSource: "hybrid",
      };
    }

    return {
      goal,
      matched: true,
      confidence,
      extractedFields,
      missingFields: [],
      reason: `Verified goal "${goal.name}" across conversation context.`,
      evaluationSource: "hybrid",
    };
  });

  return { matches, extractedFields };
}

/**
 * Persists goal completion atomically (preventing duplicate completions &
 * repeated score increments), updates deal stage/temperature safely without
 * overwriting protected manual overrides or won/lost deals.
 */
export async function applyAchievedConversationGoal(params: {
  admin: SupabaseClient;
  accountId: string;
  deal: Deal;
  match: EvaluatedGoalMatch;
}): Promise<{ applied: boolean; reason: string; movedStageId?: string }> {
  const { admin, accountId, deal, match } = params;
  const { goal } = match;

  // Respect manual overrides and closed won/lost deals
  if (deal.manual_override) {
    return { applied: false, reason: "MANUAL_OVERRIDE_PROTECTED" };
  }
  if (deal.status === "won" || deal.status === "lost") {
    return { applied: false, reason: "CLOSED_DEAL_PROTECTED" };
  }

  const idempotencyKey = goal.allow_requalification
    ? `goal:${goal.id}:deal:${deal.id}`
    : `goal:${goal.id}:contact:${deal.contact_id}`;

  const status =
    goal.mode === "approval_required" ? "pending_approval" : "completed";

  const { data: completion, error: compErr } = await admin
    .from("conversation_goal_completions")
    .upsert(
      {
        account_id: accountId,
        goal_id: goal.id,
        contact_id: deal.contact_id,
        conversation_id: deal.conversation_id ?? null,
        deal_id: deal.id,
        status,
        confidence: match.confidence,
        evaluation_source: match.evaluationSource,
        extracted_fields: match.extractedFields,
        reason: match.reason,
        idempotency_key: idempotencyKey,
        score_applied: status === "completed" ? goal.score_delta : 0,
      },
      {
        onConflict: "account_id,idempotency_key",
        ignoreDuplicates: true,
      },
    )
    .select("id")
    .maybeSingle();

  if (compErr || !completion) {
    return {
      applied: false,
      reason: compErr ? compErr.message : "GOAL_ALREADY_COMPLETED",
    };
  }

  if (status === "pending_approval") {
    return { applied: true, reason: "QUEUED_FOR_APPROVAL" };
  }

  const patch: Record<string, unknown> = {
    classification_reason: match.reason,
    updated_at: new Date().toISOString(),
  };

  if (goal.target_temperature) {
    patch.lead_temperature = goal.target_temperature;
  }

  if (goal.score_delta !== 0) {
    const baseScore = Number(deal.lead_score ?? 0);
    patch.lead_score = Math.min(100, Math.max(0, baseScore + goal.score_delta));
  }

  let movedStageId: string | undefined;
  if (
    goal.target_stage_id &&
    goal.target_stage_id !== deal.stage_id &&
    (!goal.target_pipeline_id || goal.target_pipeline_id === deal.pipeline_id)
  ) {
    patch.stage_id = goal.target_stage_id;
    movedStageId = goal.target_stage_id;
  }

  await admin
    .from("deals")
    .update(patch)
    .eq("id", deal.id)
    .eq("account_id", accountId);

  await admin.from("lead_classification_history").insert({
    account_id: accountId,
    deal_id: deal.id,
    event_type: movedStageId ? "rule_stage_moved" : "rule_classification",
    previous_temperature: deal.lead_temperature ?? "unclassified",
    new_temperature:
      (patch.lead_temperature as LeadTemperature | undefined) ??
      deal.lead_temperature ??
      "unclassified",
    previous_score: deal.lead_score ?? null,
    new_score: (patch.lead_score as number | undefined) ?? deal.lead_score ?? null,
    previous_stage_id: deal.stage_id,
    new_stage_id: movedStageId ?? deal.stage_id,
    classification_source: "rule",
    reason: match.reason,
  });

  return { applied: true, reason: "GOAL_APPLIED", movedStageId };
}
