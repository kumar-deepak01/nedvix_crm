export const CRM_MILESTONES = [
  "qualified_lead",
  "demo_requested",
  "demo_booked",
  "demo_attended",
  "admission_confirmed",
  "payment_received",
  "won_deal",
] as const;

export type CrmMilestone = (typeof CRM_MILESTONES)[number];

export type MetaMessagingEventName =
  | "LeadSubmitted"
  | "QualifiedLead"
  | "Purchase";

export interface CrmMilestoneMetaMapping {
  milestone: CrmMilestone;
  label: string;
  description: string;
  metaEventName: MetaMessagingEventName;
  optimizationEligible: boolean;
  requiresVerifiedValue: boolean;
  recommendedDefault: boolean;
}

export const CRM_MILESTONE_CATALOG: Record<
  CrmMilestone,
  CrmMilestoneMetaMapping
> = {
  qualified_lead: {
    milestone: "qualified_lead",
    label: "Qualified Lead",
    description:
      "Lead moved to a mapped qualified pipeline stage or verified as qualified.",
    metaEventName: "QualifiedLead",
    optimizationEligible: true,
    requiresVerifiedValue: false,
    recommendedDefault: false,
  },
  demo_requested: {
    milestone: "demo_requested",
    label: "Demo Requested",
    description:
      "Lead requested a demo (reporting signal only; does not count as a booked demo).",
    metaEventName: "LeadSubmitted",
    optimizationEligible: false,
    requiresVerifiedValue: false,
    recommendedDefault: false,
  },
  demo_booked: {
    milestone: "demo_booked",
    label: "Verified Demo Booked",
    description:
      "Confirmed calendar appointment created and linked to the WhatsApp lead.",
    metaEventName: "QualifiedLead",
    optimizationEligible: true,
    requiresVerifiedValue: false,
    recommendedDefault: true,
  },
  demo_attended: {
    milestone: "demo_attended",
    label: "Demo Attended",
    description: "Scheduled calendar appointment marked as completed.",
    metaEventName: "QualifiedLead",
    optimizationEligible: true,
    requiresVerifiedValue: false,
    recommendedDefault: false,
  },
  admission_confirmed: {
    milestone: "admission_confirmed",
    label: "Admission Confirmed",
    description:
      "Verified admission stage with confirmed deal value and currency.",
    metaEventName: "Purchase",
    optimizationEligible: true,
    requiresVerifiedValue: true,
    recommendedDefault: false,
  },
  payment_received: {
    milestone: "payment_received",
    label: "Payment Received",
    description:
      "Verified payment stage with accurate transaction value and currency.",
    metaEventName: "Purchase",
    optimizationEligible: true,
    requiresVerifiedValue: true,
    recommendedDefault: false,
  },
  won_deal: {
    milestone: "won_deal",
    label: "Won Deal",
    description:
      "Deal marked as won with verified non-zero value and currency.",
    metaEventName: "Purchase",
    optimizationEligible: true,
    requiresVerifiedValue: true,
    recommendedDefault: false,
  },
};

export interface MetaAdsConfig {
  meta_business_id: string;
  waba_id: string;
  dataset_id: string;
  ad_account_id: string;
  test_event_code: string;
  attribution_window_days: number;
  consent_confirmed: boolean;
  enabled_milestones: Record<CrmMilestone, boolean>;
  stage_mapping: Record<string, CrmMilestone | "">;
}

export const DEFAULT_ENABLED_MILESTONES: Record<CrmMilestone, boolean> = {
  qualified_lead: false,
  demo_requested: false,
  demo_booked: false,
  demo_attended: false,
  admission_confirmed: false,
  payment_received: false,
  won_deal: false,
};

export const RECOMMENDED_ENABLED_MILESTONES: Record<CrmMilestone, boolean> = {
  qualified_lead: false,
  demo_requested: false,
  demo_booked: true,
  demo_attended: false,
  admission_confirmed: false,
  payment_received: false,
  won_deal: false,
};

export const DEFAULT_META_ADS_CONFIG: MetaAdsConfig = {
  meta_business_id: "",
  waba_id: "",
  dataset_id: "",
  ad_account_id: "",
  test_event_code: "",
  attribution_window_days: 7,
  consent_confirmed: false,
  enabled_milestones: { ...DEFAULT_ENABLED_MILESTONES },
  stage_mapping: {},
};

export function normalizeMetaAdsConfig(
  raw: Record<string, unknown> | null | undefined,
): MetaAdsConfig {
  const src = raw ?? {};
  const enabledRaw =
    src.enabled_milestones && typeof src.enabled_milestones === "object"
      ? (src.enabled_milestones as Record<string, unknown>)
      : {};
  const enabled_milestones: Record<CrmMilestone, boolean> = {
    ...DEFAULT_ENABLED_MILESTONES,
  };
  for (const m of CRM_MILESTONES) {
    if (typeof enabledRaw[m] === "boolean") {
      enabled_milestones[m] = enabledRaw[m] as boolean;
    }
  }

  const stageRaw =
    src.stage_mapping && typeof src.stage_mapping === "object"
      ? (src.stage_mapping as Record<string, unknown>)
      : {};
  const stage_mapping: Record<string, CrmMilestone | ""> = {};
  for (const [stageId, val] of Object.entries(stageRaw)) {
    if (
      typeof val === "string" &&
      (val === "" || (CRM_MILESTONES as readonly string[]).includes(val))
    ) {
      stage_mapping[stageId] = val as CrmMilestone | "";
    }
  }

  const daysNum = Number(src.attribution_window_days);
  const attribution_window_days = Number.isFinite(daysNum)
    ? Math.min(28, Math.max(1, Math.round(daysNum)))
    : 7;

  return {
    meta_business_id:
      typeof src.meta_business_id === "string"
        ? src.meta_business_id.trim()
        : "",
    waba_id: typeof src.waba_id === "string" ? src.waba_id.trim() : "",
    dataset_id: typeof src.dataset_id === "string" ? src.dataset_id.trim() : "",
    ad_account_id:
      typeof src.ad_account_id === "string" ? src.ad_account_id.trim() : "",
    test_event_code:
      typeof src.test_event_code === "string"
        ? src.test_event_code.trim()
        : "",
    attribution_window_days,
    consent_confirmed: src.consent_confirmed === true,
    enabled_milestones,
    stage_mapping,
  };
}
