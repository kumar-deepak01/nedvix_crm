import { describe, expect, it, vi } from "vitest";
import {
  applyAchievedConversationGoal,
  evaluateConversationGoals,
  type ConversationGoalRow,
} from "./goals";
import {
  buildSanitizedMetaPreview,
  evaluateConversionRuleMatch,
  type ConversionRuleRow,
} from "./engine";
import { INDUSTRY_GOAL_TEMPLATES } from "./templates";
import type { Deal } from "@/types";

function makeEducationDemoGoal(
  overrides: Partial<ConversationGoalRow> = {},
): ConversationGoalRow {
  const tpl = INDUSTRY_GOAL_TEMPLATES[0].goals[1];
  return {
    id: "goal-demo-1",
    account_id: "acc-1",
    name: tpl.name,
    slug: tpl.slug,
    industry_template: "education_admission",
    description: tpl.description,
    is_enabled: true,
    mode: "automatic",
    required_fields: tpl.required_fields,
    required_intent: tpl.required_intent,
    keywords: tpl.keywords,
    excluded_phrases: tpl.excluded_phrases,
    negative_phrases: tpl.negative_phrases,
    min_confidence: tpl.min_confidence,
    target_pipeline_id: "pipe-1",
    target_stage_id: "stage-qualified",
    target_temperature: "hot",
    score_delta: 30,
    crm_milestone: "demo_requested",
    conversion_eligible: true,
    allow_requalification: false,
    ...overrides,
  };
}

function makeDeal(overrides: Partial<Deal> = {}): Deal {
  return {
    id: "deal-1",
    user_id: "user-1",
    contact_id: "contact-1",
    conversation_id: "conv-1",
    pipeline_id: "pipe-1",
    stage_id: "stage-new",
    title: "Rahul — WhatsApp Enquiry",
    value: 0,
    currency: "INR",
    lead_temperature: "warm",
    lead_score: 20,
    manual_override: false,
    status: "open",
    created_at: "2026-12-19T10:00:00Z",
    updated_at: "2026-12-19T10:00:00Z",
    ...overrides,
  };
}

describe("Conversation Goals & Hybrid Evaluation", () => {
  it("provides all 9 industry templates", () => {
    expect(INDUSTRY_GOAL_TEMPLATES.map((t) => t.id)).toEqual([
      "education_admission",
      "real_estate",
      "healthcare",
      "sales_business",
      "digital_marketing",
      "automobile",
      "ecommerce",
      "salon_beauty",
      "custom",
    ]);
  });

  it("completes Education Demo Requested across multi-message English/Hinglish context", () => {
    const goal = makeEducationDemoGoal();
    const res = evaluateConversationGoals({
      goals: [goal],
      latestMessage: "I want a free demo class tomorrow at 5 pm",
      conversationMessages: [
        "Hi",
        "My name is Rahul, I am in class 11 preparing for JEE Physics",
        "What are the fees and batch timings?",
        "I want a free demo class tomorrow at 5 pm",
      ],
    });

    expect(res.matches[0].matched).toBe(true);
    expect(res.extractedFields.student_name).toMatch(/Rahul/i);
    expect(res.extractedFields.class).toMatch(/class 11/i);
    expect(res.extractedFields.subject).toMatch(/Physics|JEE/i);
    expect(res.extractedFields.preferred_day).toMatch(/tomorrow/i);
    expect(res.extractedFields.preferred_time).toMatch(/5 pm/i);
  });

  it("supports Hinglish demo enquiries", () => {
    const goal = makeEducationDemoGoal();
    const res = evaluateConversationGoals({
      goals: [goal],
      latestMessage: "Mujhe demo chahiye kal 5 baje",
      conversationMessages: [
        "Mera naam Aman hai, 12th class NEET Biology ki taiyari kar raha hu",
        "Mujhe demo chahiye kal 5 baje",
      ],
    });
    expect(res.matches[0].matched).toBe(true);
  });

  it("rejects incomplete demo enquiries missing required fields", () => {
    const goal = makeEducationDemoGoal();
    const res = evaluateConversationGoals({
      goals: [goal],
      latestMessage: "I want a demo class",
      conversationMessages: ["Hi", "I want a demo class"],
    });
    expect(res.matches[0].matched).toBe(false);
    expect(res.matches[0].missingFields).toContain("student_name");
    expect(res.matches[0].missingFields).toContain("preferred_day");
  });

  it("rejects simple greetings, isolated numbers, and negative/cancellation intent", () => {
    const goal = makeEducationDemoGoal();
    expect(
      evaluateConversationGoals({
        goals: [goal],
        latestMessage: "Hi",
        conversationMessages: ["Hi"],
      }).matches[0].matched,
    ).toBe(false);

    expect(
      evaluateConversationGoals({
        goals: [goal],
        latestMessage: "9876543210",
        conversationMessages: ["9876543210"],
      }).matches[0].matched,
    ).toBe(false);

    expect(
      evaluateConversationGoals({
        goals: [goal],
        latestMessage: "Cancel, nahi chahiye demo",
        conversationMessages: [
          "My name is Rahul class 11 JEE Physics tomorrow 5 pm",
          "Cancel, nahi chahiye demo",
        ],
      }).matches[0].matched,
    ).toBe(false);
  });

  it("protects manual_override and closed deals and prevents duplicate score increments", async () => {
    const goal = makeEducationDemoGoal();
    const evalRes = evaluateConversationGoals({
      goals: [goal],
      latestMessage: "demo tomorrow 5 pm",
      conversationMessages: [
        "My name is Rahul class 11 JEE Physics demo tomorrow 5 pm",
      ],
    });
    const match = evalRes.matches[0];
    expect(match.matched).toBe(true);

    // Manual override is protected
    const overrideRes = await applyAchievedConversationGoal({
      admin: {} as never,
      accountId: "acc-1",
      deal: makeDeal({ manual_override: true }),
      match,
    });
    expect(overrideRes).toEqual({
      applied: false,
      reason: "MANUAL_OVERRIDE_PROTECTED",
    });

    // Won deal is protected
    const wonRes = await applyAchievedConversationGoal({
      admin: {} as never,
      accountId: "acc-1",
      deal: makeDeal({ status: "won" }),
      match,
    });
    expect(wonRes).toEqual({
      applied: false,
      reason: "CLOSED_DEAL_PROTECTED",
    });

    // Atomic duplicate prevention + single score increment
    const seen = new Set<string>();
    const updateMock = vi.fn().mockReturnValue({
      eq: () => ({ eq: async () => ({ error: null }) }),
    });
    const admin = {
      from: (table: string) => {
        if (table === "conversation_goal_completions") {
          return {
            upsert: (row: { idempotency_key: string }) => ({
              select: () => ({
                maybeSingle: async () => {
                  if (seen.has(row.idempotency_key)) {
                    return { data: null, error: null };
                  }
                  seen.add(row.idempotency_key);
                  return { data: { id: "comp-1" }, error: null };
                },
              }),
            }),
          };
        }
        if (table === "deals") {
          return { update: updateMock };
        }
        if (table === "lead_classification_history") {
          return { insert: async () => ({ error: null }) };
        }
        return {};
      },
    } as never;

    const first = await applyAchievedConversationGoal({
      admin,
      accountId: "acc-1",
      deal: makeDeal(),
      match,
    });
    expect(first.applied).toBe(true);
    expect(first.movedStageId).toBe("stage-qualified");
    expect(updateMock).toHaveBeenCalledTimes(1);

    const second = await applyAchievedConversationGoal({
      admin,
      accountId: "acc-1",
      deal: makeDeal(),
      match,
    });
    expect(second).toEqual({
      applied: false,
      reason: "GOAL_ALREADY_COMPLETED",
    });
    expect(updateMock).toHaveBeenCalledTimes(1);
  });
});

describe("Centralized Conversion Rules & Sanitized Preview", () => {
  it("evaluates rule conditions and blocks unattributed organic leads when required", () => {
    const rule: ConversionRuleRow = {
      id: "rule-1",
      account_id: "acc-1",
      name: "Demo Booked → Meta QualifiedLead",
      is_enabled: true,
      source_type: "appointment_confirmed",
      goal_id: null,
      pipeline_id: "pipe-1",
      stage_id: null,
      conditions: { min_confidence: 0.7, require_ad_attribution: true },
      provider: "meta_ads",
      provider_event_name: "QualifiedLead",
      delivery_mode: "automatic",
    };

    expect(
      evaluateConversionRuleMatch({
        rule,
        sourceType: "appointment_confirmed",
        pipelineId: "pipe-1",
        confidence: 0.9,
        hasValidAttribution: false,
      }).matched,
    ).toBe(false);

    expect(
      evaluateConversionRuleMatch({
        rule,
        sourceType: "appointment_confirmed",
        pipelineId: "pipe-1",
        confidence: 0.9,
        hasValidAttribution: true,
      }).matched,
    ).toBe(true);
  });

  it("builds sanitized Meta preview with zero PII or conversation text", () => {
    const preview = buildSanitizedMetaPreview({
      milestone: "demo_booked",
      wabaId: "waba-123",
      datasetId: "ds-456",
      testEventCode: "TEST99",
    });
    expect(preview.metaEventName).toBe("QualifiedLead");
    expect(preview.optimizationEligible).toBe(true);
    expect(preview.payloadPreview).toEqual({
      dataset_id: "ds-456",
      event_name: "QualifiedLead",
      action_source: "business_messaging",
      messaging_channel: "whatsapp",
      user_data: {
        whatsapp_business_account_id: "waba-123",
        ctwa_clid: "<captured_ctwa_clid_unhashed>",
      },
      test_event_code: "TEST99",
    });
  });
});
