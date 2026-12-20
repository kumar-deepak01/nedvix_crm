import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelPendingAiVoiceCalls,
  DEFAULT_VOICE_CALLING_CONFIG,
  dispatchScheduledAiVoiceCall,
  isWithinCallingHours,
  scheduleAiVoiceCallForEnquiry,
} from "@/lib/integrations/ai-voice/service";
import { dispatchIntegrationEvent } from "@/lib/integrations/core/event-dispatcher";
import { processIntegrationActionLogs } from "@/lib/integrations/core/worker";
import { syncGoogleCalendarInbound } from "@/lib/integrations/google-calendar/service";
import { evaluateAndDispatchConversion } from "@/lib/integrations/conversion-engine/engine";

const mockIsAccountActive = vi.fn(async () => true);
vi.mock("@/lib/platform/lifecycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/lifecycle")>();
  return {
    ...actual,
    isAccountActiveForBackground: () => mockIsAccountActive(),
  };
});

vi.mock("@/lib/integrations/core/safe-http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/integrations/core/safe-http")>();
  return {
    ...actual,
    validateSafeOutboundUrl: vi.fn(async () => ({ ok: true })),
    safeOutboundFetch: vi.fn(async () => ({
      ok: true,
      status: 200,
      json: { call_id: "ext_call_123", status: "queued" },
      text: '{"call_id":"ext_call_123"}',
    })),
  };
});

vi.mock("@/lib/integrations/core/google-oauth", () => ({
  getValidGoogleAccessToken: vi.fn(async () => ({
    ok: true,
    accessToken: "mock-google-token",
  })),
}));

describe("End-to-End Integration Wiring & Lightweight AI Calling", () => {
  beforeEach(() => {
    mockIsAccountActive.mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ updates: { updatedRange: "Leads!A2:E2" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("schedules at most ONE AI Voice Call on first WhatsApp enquiry and blocks duplicates", async () => {
    const existingCalls: Array<{ id: string; status: string; created_at: string; cancelled_at: string | null }> = [];
    const insertedLogs: unknown[] = [];

    const admin = {
      from: (table: string) => {
        if (table === "organization_integrations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      status: "connected",
                      event_sharing_enabled: true,
                      config: {
                        ...DEFAULT_VOICE_CALLING_CONFIG,
                        call_api_url: "https://voice.example.com/calls",
                        rules: {
                          ...DEFAULT_VOICE_CALLING_CONFIG.rules,
                          auto_calling_enabled: true,
                          delay_minutes: 5,
                          require_calling_consent: true,
                        },
                      },
                    },
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "ai_voice_calls") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: async () => ({ data: existingCalls }),
                  }),
                }),
              }),
            }),
            upsert: (row: Record<string, unknown>) => ({
              select: () => ({
                maybeSingle: async () => {
                  if (existingCalls.length > 0) return { data: null };
                  existingCalls.push({
                    id: "vc-1",
                    status: "queued",
                    created_at: String(row.enquiry_boundary_at),
                    cancelled_at: null,
                  });
                  return { data: { id: "vc-1" } };
                },
              }),
            }),
          };
        }
        if (table === "integration_action_logs") {
          return {
            upsert: async (row: unknown) => {
              insertedLogs.push(row);
              return { data: row };
            },
          };
        }
        return {};
      },
    } as never;

    const first = await scheduleAiVoiceCallForEnquiry({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
      conversationId: "conv-1",
      phoneNumber: "+919876543210",
      contactName: "Aarav",
      consentVerified: true,
      consentSource: "whatsapp_opt_in",
      enquiryAt: new Date("2026-12-20T04:30:00.000Z"),
    });
    expect(first.scheduled).toBe(true);
    expect(first.scheduledFor).toBe("2026-12-20T04:35:00.000Z");
    expect(insertedLogs).toHaveLength(1);

    // Follow-up message 1 minute later must NOT duplicate or reset timer
    const second = await scheduleAiVoiceCallForEnquiry({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
      conversationId: "conv-1",
      phoneNumber: "+919876543210",
      contactName: "Aarav",
      consentVerified: true,
      consentSource: "whatsapp_opt_in",
      enquiryAt: new Date("2026-12-20T04:31:00.000Z"),
    });
    expect(second.scheduled).toBe(false);
    expect(second.reason).toBe("FIRST_ENQUIRY_ALREADY_SCHEDULED");
    expect(insertedLogs).toHaveLength(1);
  });

  it("blocks AI Voice Call when calling consent is missing", async () => {
    const admin = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  status: "connected",
                  event_sharing_enabled: true,
                  config: {
                    ...DEFAULT_VOICE_CALLING_CONFIG,
                    call_api_url: "https://voice.example.com/calls",
                    rules: {
                      ...DEFAULT_VOICE_CALLING_CONFIG.rules,
                      auto_calling_enabled: true,
                      require_calling_consent: true,
                    },
                  },
                },
              }),
            }),
          }),
        }),
      }),
    } as never;

    const res = await scheduleAiVoiceCallForEnquiry({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
      conversationId: "conv-1",
      phoneNumber: "+919876543210",
      contactName: "Aarav",
      consentVerified: false,
    });
    expect(res.scheduled).toBe(false);
    expect(res.reason).toBe("EXPLICIT_CALLING_CONSENT_REQUIRED");
  });

  it("cancels pending calls on disable and never dispatches cancelled calls after re-enable", async () => {
    let callStatus = "queued";
    let cancelledAt: string | null = null;
    let logStatus = "pending";

    const admin = {
      from: (table: string) => {
        if (table === "ai_voice_calls") {
          return {
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: () => {
                  callStatus = String(patch.status);
                  cancelledAt = String(patch.cancelled_at);
                  return {
                    select: async () => ({ data: [{ id: "vc-1" }] }),
                  };
                },
              }),
            }),
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "vc-1",
                      status: callStatus,
                      request_id: "req_1",
                      cancelled_at: cancelledAt,
                    },
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "integration_action_logs") {
          return {
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: () => ({
                  in: async () => {
                    logStatus = String(patch.status);
                    return { data: null };
                  },
                }),
              }),
            }),
          };
        }
        if (table === "organization_integrations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      status: "connected",
                      event_sharing_enabled: true,
                      encrypted_access_token: null,
                      encrypted_secondary_secret: null,
                      config: {
                        ...DEFAULT_VOICE_CALLING_CONFIG,
                        call_api_url: "https://voice.example.com/calls",
                        rules: {
                          ...DEFAULT_VOICE_CALLING_CONFIG.rules,
                          auto_calling_enabled: true,
                        },
                      },
                    },
                  }),
                }),
              }),
            }),
          };
        }
        return {};
      },
    } as never;

    const cancelRes = await cancelPendingAiVoiceCalls(admin, "acc-1");
    expect(cancelRes.cancelled).toBe(1);
    expect(callStatus).toBe("cancelled");
    expect(logStatus).toBe("cancelled");

    // Re-enabled later: dispatch must skip cancelled call!
    const dispatchRes = await dispatchScheduledAiVoiceCall({
      admin,
      accountId: "acc-1",
      payload: { voiceCallId: "vc-1", contactId: "c-1", conversationId: "conv-1" },
    });
    expect(dispatchRes.outcome).toBe("skipped");
    expect(dispatchRes.error).toBe("CALL_ALREADY_CANCELLED_OR_DISPATCHED");
  });

  it("enforces calling hours in organization timezone", () => {
    const cfg = {
      ...DEFAULT_VOICE_CALLING_CONFIG,
      default_timezone: "Asia/Kolkata",
      rules: {
        ...DEFAULT_VOICE_CALLING_CONFIG.rules,
        allowed_days: [1, 2, 3, 4, 5],
        start_time: "09:00",
        end_time: "19:00",
      },
    };
    // Monday 2026-12-21 10:00 IST = 04:30 UTC
    expect(isWithinCallingHours(cfg, new Date("2026-12-21T04:30:00.000Z")).allowed).toBe(true);
    // Monday 2026-12-21 22:00 IST = 16:30 UTC
    const night = isWithinCallingHours(cfg, new Date("2026-12-21T16:30:00.000Z"));
    expect(night.allowed).toBe(false);
    expect(night.nextAllowedAt.getTime()).toBeGreaterThan(
      Date.parse("2026-12-21T16:30:00.000Z"),
    );
  });

  it("dispatches Google Sheets + Automations independently of Meta Ads and guards inbound webhook loops", async () => {
    const logUpserts: Array<{ provider: string; idempotency_key: string }> = [];

    const admin = {
      from: (table: string) => {
        if (table === "organization_integrations") {
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  eq: () => ({
                    eq: async () => ({
                      data: [
                        {
                          provider: "google_sheets",
                          status: "connected",
                          event_sharing_enabled: true,
                          config: {
                            spreadsheet_id: "sheet-1",
                            sheet_name: "Leads",
                            column_mapping: { A: "contact_name" },
                          },
                        },
                      ],
                    }),
                  }),
                }),
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      status: "connected",
                      event_sharing_enabled: true,
                      config: {
                        spreadsheet_id: "sheet-1",
                        sheet_name: "Leads",
                        column_mapping: { A: "contact_name" },
                      },
                    },
                  }),
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ data: null }) }) }),
          };
        }
        if (table === "integration_sync_mappings") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({ data: null }),
                    }),
                  }),
                }),
              }),
            }),
            upsert: async () => ({ data: null }),
          };
        }
        if (table === "integration_automations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: async () => ({
                    data: [
                      {
                        id: "rule-1",
                        account_id: "acc-1",
                        name: "Notify Make",
                        is_enabled: true,
                        trigger_event: "lead.created",
                        conditions: {},
                        actions: [{ provider: "make", action: "send_webhook" }],
                        delay_minutes: 0,
                        require_approval: false,
                      },
                    ],
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "integration_action_logs") {
          return {
            upsert: (row: { provider: string; idempotency_key: string }) => {
              logUpserts.push(row);
              return {
                select: () => ({
                  maybeSingle: async () => ({ data: { id: "log-1" } }),
                }),
              };
            },
          };
        }
        return {};
      },
    } as never;

    const res = await dispatchIntegrationEvent({
      admin,
      accountId: "acc-1",
      eventType: "lead.created",
      entityType: "deal",
      entityId: "deal-1",
      contactId: "c-1",
      dealId: "deal-1",
      skipOutboundWebhooks: true,
      record: { contact_name: "Aarav" },
    });

    expect(res.sheetsSynced).toBe(true);
    expect(res.webhooksDelivered).toBe(0);
    expect(res.automationsQueued).toBe(1);
    expect(logUpserts[0]?.provider).toBe("make");
  });

  it("recovers Google Calendar inbound changes without touching unrelated external events", async () => {
    const updates: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: "gcal-linked-1",
                status: "confirmed",
                summary: "Updated Demo",
                start: { dateTime: "2026-12-22T10:00:00.000Z" },
                end: { dateTime: "2026-12-22T10:30:00.000Z" },
              },
              {
                id: "gcal-unrelated-personal",
                status: "confirmed",
                summary: "Dentist Appointment",
              },
            ],
            nextSyncToken: "sync-token-2",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const admin = {
      from: (table: string) => {
        if (table === "integration_calendar_watches") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: "watch-1", sync_token: "sync-token-1" },
                  }),
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ data: null }) }) }),
          };
        }
        if (table === "calendar_events") {
          return {
            select: () => ({
              eq: () => ({
                eq: (_col: string, val: string) => ({
                  maybeSingle: async () =>
                    val === "gcal-linked-1"
                      ? {
                          data: {
                            id: "crm-evt-1",
                            title: "Old Demo",
                            start_at: "2026-12-22T09:00:00.000Z",
                            end_at: "2026-12-22T09:30:00.000Z",
                            status: "scheduled",
                            meeting_link: null,
                          },
                        }
                      : { data: null },
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              updates.push(patch);
              return { eq: () => ({ eq: async () => ({ data: null }) }) };
            },
          };
        }
        return {};
      },
    } as never;

    const res = await syncGoogleCalendarInbound({
      admin,
      accountId: "acc-1",
      calendarId: "primary",
    });

    expect(res.ok).toBe(true);
    expect(res.updated).toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.title).toBe("Updated Demo");
  });

  it("processes due integration_action_logs atomically via worker", async () => {
    const updatedStatuses: string[] = [];
    const admin = {
      rpc: async () => ({
        data: [
          {
            id: "job-1",
            account_id: "acc-1",
            provider: "google_sheets",
            event_type: "lead.created",
            action_type: "google_sheets_sync",
            entity_id: "deal-1",
            idempotency_key: "sheets:lead.created:deal-1",
            status: "processing",
            locked_by: "worker-1",
            attempts: 0,
            scheduled_at: null,
            next_retry_at: null,
            payload: {
              entityType: "deal",
              entityId: "deal-1",
              triggerEvent: "lead.created",
              record: { contact_name: "Aarav" },
            },
          },
        ],
        error: null,
      }),
      from: (table: string) => {
        if (table === "organization_integrations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      status: "connected",
                      event_sharing_enabled: true,
                      config: {
                        spreadsheet_id: "sheet-1",
                        sheet_name: "Leads",
                        column_mapping: { A: "contact_name" },
                      },
                    },
                  }),
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ data: null }) }) }),
          };
        }
        if (table === "integration_sync_mappings") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({ data: null }),
                    }),
                  }),
                }),
              }),
            }),
            upsert: async () => ({ data: null }),
          };
        }
        if (table === "integration_action_logs") {
          return {
            update: (patch: { status: string }) => {
              updatedStatuses.push(patch.status);
              return {
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({ data: null }),
                  }),
                }),
              };
            },
          };
        }
        return {};
      },
    } as never;

    const res = await processIntegrationActionLogs(admin, new Date(), 10);
    expect(res.claimed).toBe(1);
    expect(res.succeeded).toBe(1);
    expect(updatedStatuses).toEqual(["success"]);
  });

  it("enforces lease fencing (locked_by + processing) when finishing a claimed job", async () => {
    const eqCalls: Array<[string, unknown]> = [];
    const admin = {
      rpc: async () => ({
        data: [
          {
            id: "job-fenced",
            account_id: "acc-1",
            provider: "google_sheets",
            event_type: "lead.created",
            action_type: "google_sheets_sync",
            entity_id: "deal-1",
            idempotency_key: "sheets:lead.created:deal-1",
            status: "processing",
            locked_by: "cron-fence-123",
            attempts: 0,
            scheduled_at: null,
            next_retry_at: null,
            payload: { entityType: "deal", entityId: "deal-1", record: { contact_name: "Aarav" } },
          },
        ],
        error: null,
      }),
      from: (table: string) => {
        if (table === "organization_integrations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null }),
                }),
              }),
            }),
          };
        }
        if (table === "integration_action_logs") {
          return {
            update: () => ({
              eq: (col1: string, val1: unknown) => {
                eqCalls.push([col1, val1]);
                return {
                  eq: (col2: string, val2: unknown) => {
                    eqCalls.push([col2, val2]);
                    return {
                      eq: async (col3: string, val3: unknown) => {
                        eqCalls.push([col3, val3]);
                        return { data: null };
                      },
                    };
                  },
                };
              },
            }),
          };
        }
        return {};
      },
    } as never;

    await processIntegrationActionLogs(admin, new Date(), 5);
    expect(eqCalls).toContainEqual(["status", "processing"]);
    expect(eqCalls).toContainEqual(["locked_by", "cron-fence-123"]);
  });

  it("evaluates centralized conversion engine without crashing when Meta Ads is disconnected", async () => {
    const admin = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: async () => ({ data: [] }),
            }),
            in: () => ({
              eq: () => ({
                eq: async () => ({ data: [] }),
              }),
            }),
            maybeSingle: async () => ({ data: null }),
          }),
        }),
      }),
    } as never;

    const res = await evaluateAndDispatchConversion({
      admin,
      accountId: "acc-1",
      sourceType: "rule_qualification",
      milestone: "qualified_lead",
      contactId: "c-1",
    });
    expect(res.dispatched).toBe(false);
  });
});
