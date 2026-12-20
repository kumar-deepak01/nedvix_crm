import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_SECTIONS,
  SECTION_META,
  resolveSection,
} from "@/components/settings/settings-sections";
import { INTEGRATION_REGISTRY } from "@/lib/integrations/registry";
import {
  captureWhatsAppAdAttribution,
  findActiveAttributionForContact,
} from "./attribution";
import {
  buildMetaCapiPayload,
  verifyMetaDatasetConnection,
} from "./capi";
import { recordAndDeliverMetaConversion } from "./delivery";
import { encrypt } from "@/lib/whatsapp/encryption";

const mockIsAccountActive = vi.fn();
vi.mock("@/lib/platform/lifecycle", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/platform/lifecycle")>();
  return {
    ...actual,
    isAccountActiveForBackground: (...args: unknown[]) =>
      mockIsAccountActive(...args),
  };
});

describe("Settings Integrations Tab & Registry", () => {
  it("places Integrations directly below API keys in Settings Workspace", () => {
    const apiIdx = SETTINGS_SECTIONS.indexOf("api");
    const intIdx = SETTINGS_SECTIONS.indexOf("integrations");
    expect(apiIdx).toBeGreaterThan(-1);
    expect(intIdx).toBe(apiIdx + 1);
    expect(intIdx).toBe(SETTINGS_SECTIONS.length - 1);
    expect(SECTION_META.integrations.group).toBe("workspace");
    expect(SECTION_META.integrations.label).toBe("Integrations");
    expect(resolveSection("integrations")).toBe("integrations");
  });

  it("registers Meta Ads as functional and future providers as Coming Soon", () => {
    const ids = INTEGRATION_REGISTRY.map((i) => i.id);
    expect(ids).toEqual([
      "meta_ads",
      "ai_voice_calling",
      "google_ads",
      "google_calendar",
      "google_sheets",
      "razorpay",
      "make",
      "custom_webhooks",
    ]);
    expect(INTEGRATION_REGISTRY[0].availability).toBe("functional");
    for (const future of INTEGRATION_REGISTRY.slice(1)) {
      expect(future.availability).toBe("coming_soon");
    }
  });
});

describe("Click-to-WhatsApp Attribution Capture", () => {
  it("ignores organic messages and empty referrals without DB writes", async () => {
    const upsert = vi.fn();
    const admin = { from: () => ({ upsert }) } as never;

    const organic = await captureWhatsAppAdAttribution({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
      conversationId: "conv-1",
      whatsappMessageId: "wamid.1",
      referral: undefined,
      receivedAt: new Date("2026-12-19T10:00:00Z"),
    });
    expect(organic).toEqual({ captured: false, reason: "NO_REFERRAL" });

    const empty = await captureWhatsAppAdAttribution({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
      conversationId: "conv-1",
      whatsappMessageId: "wamid.2",
      referral: { source_type: "ad" },
      receivedAt: new Date("2026-12-19T10:00:00Z"),
    });
    expect(empty).toEqual({ captured: false, reason: "EMPTY_REFERRAL" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("captures ctwa_clid verbatim with idempotent onConflict for webhook retries", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const admin = { from: () => ({ upsert }) } as never;

    const res = await captureWhatsAppAdAttribution({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
      conversationId: "conv-1",
      whatsappMessageId: "wamid.ad1",
      referral: {
        ctwa_clid: "CTWA_RAW_CLICK_123",
        source_id: "ad_999",
        source_type: "ad",
      },
      receivedAt: new Date("2026-12-19T10:00:00Z"),
    });

    expect(res).toEqual({ captured: true });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        ctwa_clid: "CTWA_RAW_CLICK_123",
        source_id: "ad_999",
        whatsapp_message_id: "wamid.ad1",
      }),
      {
        onConflict: "account_id,whatsapp_message_id",
        ignoreDuplicates: true,
      },
    );
  });
});

describe("Meta CAPI Payload, Verification & Delivery", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    mockIsAccountActive.mockResolvedValue(true);
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it("builds official business_messaging payload without PII", () => {
    const payload = buildMetaCapiPayload({
      wabaId: "waba-1",
      ctwaClid: "CTWA_RAW_999",
      eventName: "QualifiedLead",
      eventTimeUnix: 1766140800,
      eventId: "nedvix_demo_booked_abc",
      testEventCode: "TEST123",
    });

    expect(payload).toEqual({
      data: [
        {
          event_name: "QualifiedLead",
          event_time: 1766140800,
          event_id: "nedvix_demo_booked_abc",
          action_source: "business_messaging",
          messaging_channel: "whatsapp",
          user_data: {
            whatsapp_business_account_id: "waba-1",
            ctwa_clid: "CTWA_RAW_999",
          },
        },
      ],
      test_event_code: "TEST123",
    });
  });

  it("rejects mismatched dataset and WABA business ownership", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "ds-1",
            name: "Dataset 1",
            owner_business: { id: "biz-A" },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "waba-1",
            name: "WABA 1",
            owner_business_info: { id: "biz-B" },
          }),
          { status: 200 },
        ),
      ) as typeof fetch;

    const res = await verifyMetaDatasetConnection({
      accessToken: "token-1234567890",
      wabaId: "waba-1",
      datasetId: "ds-1",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("different Meta Business portfolios");
  });

  it("skips delivery when integration or milestone is disabled", async () => {
    const admin = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "int-1",
                  account_id: "acc-1",
                  provider: "meta_ads",
                  status: "connected",
                  event_sharing_enabled: false,
                  encrypted_access_token: encrypt("secret-token-123456"),
                  config: {
                    waba_id: "waba-1",
                    dataset_id: "ds-1",
                    consent_confirmed: true,
                    enabled_milestones: { demo_booked: true },
                  },
                },
                error: null,
              }),
            }),
          }),
        }),
      }),
    } as never;

    const res = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "demo_booked",
      contactId: "c-1",
      appointmentId: "apt-1",
    });
    expect(res).toEqual({
      queued: false,
      delivered: false,
      reason: "INTEGRATION_INACTIVE_OR_DISABLED",
    });
  });

  it("delivers verified demo_booked conversion and prevents duplicates on retry/reschedule", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ events_received: 1, fbtrace_id: "fb-1" }), {
        status: 200,
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const seenKeys = new Set<string>();
    const admin = {
      from: (table: string) => {
        if (table === "organization_integrations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "int-1",
                      account_id: "acc-1",
                      provider: "meta_ads",
                      status: "connected",
                      event_sharing_enabled: true,
                      encrypted_access_token: encrypt("secret-token-123456"),
                      config: {
                        waba_id: "waba-1",
                        dataset_id: "ds-1",
                        consent_confirmed: true,
                        enabled_milestones: {
                          demo_booked: true,
                          demo_requested: false,
                        },
                      },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === "whatsapp_ad_attributions") {
          const chain: Record<string, unknown> = {
            select: () => chain,
            eq: () => chain,
            not: () => chain,
            gte: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({
              data: {
                id: "attr-1",
                account_id: "acc-1",
                contact_id: "c-1",
                conversation_id: "conv-1",
                deal_id: "deal-1",
                ctwa_clid: "CTWA_LIVE_123",
                source_id: "ad-1",
                source_type: "ad",
                referral_at: "2026-12-19T09:00:00Z",
                expires_at: "2026-12-26T09:00:00Z",
              },
              error: null,
            }),
          };
          return chain;
        }
        if (table === "integration_conversion_events") {
          return {
            upsert: (row: { idempotency_key: string }) => ({
              select: () => ({
                maybeSingle: async () => {
                  if (seenKeys.has(row.idempotency_key)) {
                    return { data: null, error: null };
                  }
                  seenKeys.add(row.idempotency_key);
                  return { data: { id: "ev-row-1" }, error: null };
                },
              }),
            }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        return {};
      },
    } as never;

    // 1st verified demo booking delivers
    const first = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "demo_booked",
      contactId: "c-1",
      appointmentId: "apt-1",
      eventTime: new Date("2026-12-19T12:00:00Z"),
    });
    expect(first.delivered).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Reschedule / duplicate for same appointmentId is deduplicated
    const dup = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "demo_booked",
      contactId: "c-1",
      appointmentId: "apt-1",
      eventTime: new Date("2026-12-19T13:00:00Z"),
    });
    expect(dup.reason).toBe("DUPLICATE_PREVENTED");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Different qualification milestone on the same opportunity (e.g. demo_booked + qualified_lead)
    // is also deduplicated by canonical business-outcome key
    const dupCrossMilestone = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "demo_booked",
      contactId: "c-1",
      dealId: "deal-1",
      appointmentId: "apt-2",
      eventTime: new Date("2026-12-19T14:00:00Z"),
    });
    expect(dupCrossMilestone.delivered).toBe(true);
    const dupSecondSameDeal = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "demo_booked",
      contactId: "c-1",
      dealId: "deal-1",
      appointmentId: "apt-3",
      eventTime: new Date("2026-12-19T15:00:00Z"),
    });
    expect(dupSecondSameDeal.reason).toBe("DUPLICATE_PREVENTED");

    // Unverified demo_requested is disabled and never fires
    const unverified = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "demo_requested",
      contactId: "c-1",
      eventTime: new Date("2026-12-19T12:00:00Z"),
    });
    expect(unverified.reason).toBe("MILESTONE_DISABLED");
  });

  it("refuses Purchase without verified payment evidence even if dealValue > 0, and never downgrades to QualifiedLead", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    const admin = {
      from: (table: string) => {
        if (table === "organization_integrations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "int-1",
                      account_id: "acc-1",
                      provider: "meta_ads",
                      status: "connected",
                      event_sharing_enabled: true,
                      encrypted_access_token: encrypt("secret-token-123456"),
                      config: {
                        waba_id: "waba-1",
                        dataset_id: "ds-1",
                        consent_confirmed: true,
                        enabled_milestones: {
                          won_deal: true,
                          admission_confirmed: true,
                        },
                      },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "whatsapp_ad_attributions") {
          const chain: Record<string, unknown> = {
            select: () => chain,
            eq: () => chain,
            not: () => chain,
            gte: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({
              data: {
                id: "attr-1",
                account_id: "acc-1",
                contact_id: "c-1",
                conversation_id: "conv-1",
                deal_id: "deal-1",
                ctwa_clid: "CTWA_LIVE_123",
                source_id: "ad-1",
                source_type: "ad",
                referral_at: "2026-12-19T09:00:00Z",
                expires_at: "2026-12-26T09:00:00Z",
              },
              error: null,
            }),
          };
          return chain;
        }
        return {};
      },
    } as never;

    const res = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "won_deal",
      contactId: "c-1",
      dealId: "deal-1",
      dealValue: 5000,
      currency: "INR",
    });
    expect(res.reason).toBe("VERIFIED_PAYMENT_REQUIRED");
    expect(fetchMock).not.toHaveBeenCalled();

    const admRes = await recordAndDeliverMetaConversion({
      admin,
      accountId: "acc-1",
      milestone: "admission_confirmed",
      contactId: "c-1",
      dealId: "deal-1",
      dealValue: 5000,
      currency: "INR",
    });
    expect(admRes.reason).toBe("VERIFIED_PAYMENT_REQUIRED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces server-only grants on organization_integrations and failure isolation in 087/088", () => {
    const sql087 = readFileSync(
      join(process.cwd(), "supabase", "migrations", "087_integrations_hub_and_meta_capi.sql"),
      "utf8",
    );
    const sql088 = readFileSync(
      join(process.cwd(), "supabase", "migrations", "088_conversion_engine_and_goals.sql"),
      "utf8",
    );

    expect(sql087).toContain(
      "REVOKE ALL ON public.organization_integrations FROM PUBLIC, authenticated, anon;",
    );
    expect(sql087).not.toContain(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON public.organization_integrations TO authenticated",
    );
    expect(sql088).toContain(
      "REVOKE ALL ON public.organization_integrations FROM PUBLIC, authenticated, anon;",
    );
    expect(sql088).toContain("WHEN OTHERS THEN");
    expect(sql088).toContain("INSERT INTO public.conversion_business_events");
    expect(sql088).not.toContain("INSERT INTO public.integration_conversion_events");
  });

  it("returns null when attribution is expired", async () => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      not: () => chain,
      gte: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: null, error: null }),
    };
    const admin = { from: () => chain } as never;
    const active = await findActiveAttributionForContact({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
      asOf: new Date("2026-12-30T00:00:00Z"),
    });
    expect(active).toBeNull();
  });
});
