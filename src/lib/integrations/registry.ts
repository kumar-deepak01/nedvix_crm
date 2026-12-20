export type IntegrationProviderId =
  | "meta_ads"
  | "ai_voice_calling"
  | "google_ads"
  | "google_calendar"
  | "google_sheets"
  | "razorpay"
  | "make"
  | "custom_webhooks";

export type IntegrationCategory =
  | "advertising"
  | "voice"
  | "calendar"
  | "productivity"
  | "payments"
  | "automation"
  | "developer";

export type IntegrationStatus =
  | "not_connected"
  | "connected"
  | "paused"
  | "action_required";

export interface IntegrationRegistryEntry {
  id: IntegrationProviderId;
  name: string;
  description: string;
  category: IntegrationCategory;
  categoryLabel: string;
  availability: "functional" | "coming_soon";
  brandColor: string;
  /** Optional deep link to an existing settings tab instead of duplicating it. */
  existingSettingsTab?: string;
}

/**
 * Future AI Voice Calling provider contract (Phase 9).
 * Prepared for future provider adapters without implementing calling APIs
 * or introducing calling dependencies today.
 */
export interface VoiceCallingBusinessHours {
  timezone: string;
  days: number[];
  startTime: string;
  endTime: string;
}

export interface VoiceCallingProviderConfig {
  providerKey: string;
  enabled: boolean;
  triggers: {
    onNewLead: boolean;
    onQualifiedLead: boolean;
    onDemoConfirmation: boolean;
    onMissedCallFollowup: boolean;
  };
  businessHours: VoiceCallingBusinessHours;
  requireExplicitConsent: boolean;
  respectOptOut: boolean;
  autoSummarizeCalls: boolean;
  updatePipelineOnOutcome: boolean;
}

export const INTEGRATION_REGISTRY: readonly IntegrationRegistryEntry[] = [
  {
    id: "meta_ads",
    name: "Meta Ads",
    description:
      "Improve your advertising performance by sharing qualified WhatsApp lead conversions with Meta.",
    category: "advertising",
    categoryLabel: "Advertising",
    availability: "functional",
    brandColor: "#0866FF",
  },
  {
    id: "ai_voice_calling",
    name: "AI Voice Calling",
    description:
      "Automate outbound qualification, demo confirmation calls, and missed-call follow-ups with consent controls.",
    category: "voice",
    categoryLabel: "Voice & Calling",
    availability: "coming_soon",
    brandColor: "#EA580C",
  },
  {
    id: "google_ads",
    name: "Google Ads",
    description:
      "Sync offline CRM conversions and qualified lead milestones with Google Ads campaigns.",
    category: "advertising",
    categoryLabel: "Advertising",
    availability: "coming_soon",
    brandColor: "#4285F4",
  },
  {
    id: "google_calendar",
    name: "Google Calendar",
    description:
      "Two-way calendar sync for team availability, demo scheduling, and automatic Meet links.",
    category: "calendar",
    categoryLabel: "Scheduling",
    availability: "coming_soon",
    brandColor: "#1A73E8",
  },
  {
    id: "google_sheets",
    name: "Google Sheets",
    description:
      "Export leads, pipeline stage changes, and campaign performance rows automatically.",
    category: "productivity",
    categoryLabel: "Productivity",
    availability: "coming_soon",
    brandColor: "#0F9D58",
  },
  {
    id: "razorpay",
    name: "Razorpay",
    description:
      "Collect WhatsApp payments and reconcile verified purchase conversions automatically.",
    category: "payments",
    categoryLabel: "Payments",
    availability: "coming_soon",
    brandColor: "#2563EB",
  },
  {
    id: "make",
    name: "Make",
    description:
      "Connect NEDVIXCRM triggers and actions with Make scenarios and automated workflows.",
    category: "automation",
    categoryLabel: "Automation",
    availability: "coming_soon",
    brandColor: "#6D00CC",
  },
  {
    id: "custom_webhooks",
    name: "Custom Webhooks",
    description:
      "Stream signed real-time CRM events to your own backend endpoints.",
    category: "developer",
    categoryLabel: "Developer",
    availability: "coming_soon",
    brandColor: "#52525B",
    existingSettingsTab: "api",
  },
] as const;

export function getIntegrationById(
  id: IntegrationProviderId,
): IntegrationRegistryEntry | undefined {
  return INTEGRATION_REGISTRY.find((entry) => entry.id === id);
}
