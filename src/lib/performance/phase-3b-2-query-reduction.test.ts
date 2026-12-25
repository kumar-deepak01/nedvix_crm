import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CrmModuleId } from "@/lib/platform/modules";

const { mockSupabaseAdmin, tableCalls, state } = vi.hoisted(() => ({
  mockSupabaseAdmin: vi.fn(),
  tableCalls: {} as Record<string, number>,
  state: {
    accountActiveByOrg: {} as Record<string, { status: string; activated_at: string | null; expires_at: string | null } | null>,
    accountErrorByOrg: {} as Record<string, { message: string } | null>,
    lockedModulesByOrg: {} as Record<string, string[]>,
    entitlementErrorByOrg: {} as Record<string, { message: string } | null>,
  },
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: mockSupabaseAdmin,
}));

vi.mock("@/lib/ai/admin-client", () => ({
  supabaseAdmin: mockSupabaseAdmin,
}));

import { dispatchInboundToAiReply } from "@/lib/ai/auto-reply";
import { processInboundLeadIntelligence } from "@/lib/pipelines/lead-processor";
import { scheduleAiVoiceCallForEnquiry } from "@/lib/integrations/ai-voice/service";
import {
  invalidateAccountLifecycleCache,
  isAccountActiveForBackground,
} from "@/lib/platform/lifecycle";
import {
  getAccountLockedModules,
  invalidateEntitlementCache,
} from "@/lib/platform/entitlements";

function createQueryChain(table: string) {
  let targetOrg = "";
  const chain: Record<string, unknown> = {};
  const self = () => chain;

  chain.select = vi.fn(self);
  chain.insert = vi.fn(self);
  chain.update = vi.fn(self);
  chain.upsert = vi.fn(self);
  chain.eq = vi.fn((col: string, val: unknown) => {
    if ((col === "id" || col === "account_id") && typeof val === "string") {
      targetOrg = val;
    }
    return chain;
  });
  chain.neq = vi.fn(self);
  chain.in = vi.fn(self);
  chain.order = vi.fn(self);
  chain.limit = vi.fn(self);

  const resolveResult = () => {
    if (table === "accounts") {
      const err = state.accountErrorByOrg[targetOrg] ?? null;
      if (err) return { data: null, error: err };
      return {
        data: state.accountActiveByOrg[targetOrg] ?? {
          status: "active",
          activated_at: "2026-01-01T00:00:00Z",
          expires_at: null,
        },
        error: null,
      };
    }

    if (table === "organization_entitlements") {
      const err = state.entitlementErrorByOrg[targetOrg] ?? null;
      if (err) return { data: null, error: err };
      return {
        data: { locked_modules: state.lockedModulesByOrg[targetOrg] ?? [] },
        error: null,
      };
    }

    // Return null/empty for downstream tables so execution short-circuits cleanly
    // after passing authorization checks.
    return { data: null, error: null };
  };

  chain.maybeSingle = vi.fn(async () => resolveResult());
  chain.single = vi.fn(async () => resolveResult());
  chain.then = (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
    Promise.resolve(resolveResult()).then(resolve, reject);

  return chain;
}

function createFakeAdminClient() {
  return {
    from: (table: string) => {
      tableCalls[table] = (tableCalls[table] ?? 0) + 1;
      return createQueryChain(table);
    },
  };
}

function spyLogs() {
  const msgs: string[] = [];
  const spies = [
    vi.spyOn(console, "info").mockImplementation((...a: unknown[]) => {
      msgs.push(a.map(String).join(" "));
    }),
    vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
      msgs.push(a.map(String).join(" "));
    }),
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      msgs.push(a.map(String).join(" "));
    }),
  ];
  return {
    text: () => msgs.join("\n"),
    clear: () => {
      msgs.length = 0;
    },
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}

describe("Phase 3B.2 — AI & Webhook Database Query Reduction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(tableCalls)) delete tableCalls[k];
    state.accountActiveByOrg = {};
    state.accountErrorByOrg = {};
    state.lockedModulesByOrg = {};
    state.entitlementErrorByOrg = {};
    invalidateAccountLifecycleCache("org-a");
    invalidateAccountLifecycleCache("org-b");
    invalidateEntitlementCache("org-a");
    invalidateEntitlementCache("org-b");
    mockSupabaseAdmin.mockImplementation(() => createFakeAdminClient());
  });

  it("reuses request-scoped preloadedAccess across AI, Lead Intelligence, and AI Voice with 0 extra authorization queries and preserves per-module isolation", async () => {
    state.lockedModulesByOrg["org-a"] = ["pipelines"];

    const [active, lockedModules] = await Promise.all([
      isAccountActiveForBackground("org-a"),
      getAccountLockedModules("org-a"),
    ]);
    const preloadedAccess = { accountId: "org-a", active, lockedModules };

    expect(tableCalls["accounts"]).toBe(1);
    expect(tableCalls["organization_entitlements"]).toBe(1);

    // Clear counters before downstream calls
    for (const k of Object.keys(tableCalls)) delete tableCalls[k];

    // 1. AI Auto-Reply: 'agents' is NOT locked -> proceeds past auth (reaches AI_CONFIG_NOT_FOUND)
    const logs = spyLogs();
    await dispatchInboundToAiReply({
      accountId: "org-a",
      conversationId: "conv-1",
      contactId: "contact-1",
      configOwnerUserId: "owner-1",
      preloadedAccess,
    });
    expect(tableCalls["conversations"]).toBe(1);
    expect(logs.text()).toContain("AI_CONFIG_NOT_FOUND");
    logs.restore();

    // 2. Lead Intelligence: 'pipelines' IS locked -> immediately returns 'disabled' without querying lead_intelligence_settings
    const leadAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    const leadRes = await processInboundLeadIntelligence({
      admin: leadAdmin,
      accountId: "org-a",
      userId: "owner-1",
      contactId: "contact-1",
      contactLabel: "Test Lead",
      conversationId: "conv-1",
      whatsappMessageId: "wamid-1",
      messageText: "Interested in admission",
      receivedAt: "2026-12-25T00:00:00Z",
      preloadedAccess,
    });
    expect(leadRes).toEqual({ status: "disabled" });
    expect(tableCalls["lead_intelligence_settings"] ?? 0).toBe(0);

    // 3. AI Voice: active === true -> proceeds past lifecycle check to read organization_integrations
    const fakeAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    const voiceRes = await scheduleAiVoiceCallForEnquiry({
      admin: fakeAdmin,
      accountId: "org-a",
      contactId: "contact-1",
      conversationId: "conv-1",
      phoneNumber: "+919876543210",
      contactName: "Test Lead",
      preloadedActive: preloadedAccess.active,
    });
    expect(voiceRes.reason).toBe("VOICE_INTEGRATION_INACTIVE");
    expect(tableCalls["organization_integrations"]).toBe(1);

    // Zero additional authorization queries across all three downstream consumers
    expect(tableCalls["accounts"] ?? 0).toBe(0);
    expect(tableCalls["organization_entitlements"] ?? 0).toBe(0);
  });

  it("fails closed when preloadedAccess.active is false or when authorization DB lookups fail", async () => {
    const inactiveAccess = {
      accountId: "org-a",
      active: false,
      lockedModules: new Set<CrmModuleId>(),
    };

    const logs = spyLogs();
    await dispatchInboundToAiReply({
      accountId: "org-a",
      conversationId: "conv-1",
      contactId: "contact-1",
      configOwnerUserId: "owner-1",
      preloadedAccess: inactiveAccess,
    });
    expect(logs.text()).toContain("ACCOUNT_RESTRICTED_OR_FEATURE_LOCKED");
    logs.restore();

    const leadAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    const leadRes = await processInboundLeadIntelligence({
      admin: leadAdmin,
      accountId: "org-a",
      userId: "owner-1",
      contactId: "contact-1",
      contactLabel: "Test Lead",
      conversationId: "conv-1",
      whatsappMessageId: "wamid-2",
      messageText: "Hello",
      receivedAt: "2026-12-25T00:00:00Z",
      preloadedAccess: inactiveAccess,
    });
    expect(leadRes).toEqual({ status: "disabled" });

    const fakeAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    const voiceRes = await scheduleAiVoiceCallForEnquiry({
      admin: fakeAdmin,
      accountId: "org-a",
      contactId: "contact-1",
      conversationId: "conv-1",
      phoneNumber: "+919876543210",
      contactName: "Test Lead",
      preloadedActive: false,
    });
    expect(voiceRes).toEqual({ scheduled: false, reason: "ORGANIZATION_RESTRICTED" });
    expect(tableCalls["organization_integrations"] ?? 0).toBe(0);

    // DB lookup errors fail closed
    state.accountErrorByOrg["org-a"] = { message: "connection timeout" };
    state.entitlementErrorByOrg["org-a"] = { message: "connection timeout" };

    const [activeOnErr, lockedOnErr] = await Promise.all([
      isAccountActiveForBackground("org-a"),
      getAccountLockedModules("org-a"),
    ]);
    expect(activeOnErr).toBe(false);
    expect(lockedOnErr.has("agents")).toBe(true);
    expect(lockedOnErr.has("pipelines")).toBe(true);
  });

  it("isolates authorization across organizations and respects cache invalidation", async () => {
    state.lockedModulesByOrg["org-a"] = ["agents"];
    state.lockedModulesByOrg["org-b"] = [];

    const [activeA, lockedA] = await Promise.all([
      isAccountActiveForBackground("org-a"),
      getAccountLockedModules("org-a"),
    ]);
    const [activeB, lockedB] = await Promise.all([
      isAccountActiveForBackground("org-b"),
      getAccountLockedModules("org-b"),
    ]);

    // org-a has agents locked -> stops with ACCOUNT_RESTRICTED_OR_FEATURE_LOCKED
    const logs = spyLogs();
    await dispatchInboundToAiReply({
      accountId: "org-a",
      conversationId: "conv-a",
      contactId: "contact-a",
      configOwnerUserId: "owner-a",
      preloadedAccess: { accountId: "org-a", active: activeA, lockedModules: lockedA },
    });
    expect(logs.text()).toContain("ACCOUNT_RESTRICTED_OR_FEATURE_LOCKED");
    logs.clear();

    // org-b has agents unlocked -> proceeds past auth to AI_CONFIG_NOT_FOUND
    await dispatchInboundToAiReply({
      accountId: "org-b",
      conversationId: "conv-b",
      contactId: "contact-b",
      configOwnerUserId: "owner-b",
      preloadedAccess: { accountId: "org-b", active: activeB, lockedModules: lockedB },
    });
    expect(logs.text()).toContain("AI_CONFIG_NOT_FOUND");
    logs.clear();

    // Update org-b to lock agents and invalidate cache -> subsequent check blocks immediately
    state.lockedModulesByOrg["org-b"] = ["agents"];
    invalidateEntitlementCache("org-b");
    const lockedBAfter = await getAccountLockedModules("org-b");
    expect(lockedBAfter.has("agents")).toBe(true);

    await dispatchInboundToAiReply({
      accountId: "org-b",
      conversationId: "conv-b",
      contactId: "contact-b",
      configOwnerUserId: "owner-b",
      preloadedAccess: { accountId: "org-b", active: activeB, lockedModules: lockedBAfter },
    });
    expect(logs.text()).toContain("ACCOUNT_RESTRICTED_OR_FEATURE_LOCKED");
    logs.restore();
  });

  it("falls back to direct authorization queries when preloadedAccess is omitted", async () => {
    await dispatchInboundToAiReply({
      accountId: "org-a",
      conversationId: "conv-1",
      contactId: "contact-1",
      configOwnerUserId: "owner-1",
    });
    expect(tableCalls["accounts"]).toBe(1);
    expect(tableCalls["organization_entitlements"]).toBe(1);

    invalidateAccountLifecycleCache("org-a");
    invalidateEntitlementCache("org-a");

    const leadAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    await processInboundLeadIntelligence({
      admin: leadAdmin,
      accountId: "org-a",
      userId: "owner-1",
      contactId: "contact-1",
      contactLabel: "Test Lead",
      conversationId: "conv-1",
      whatsappMessageId: "wamid-3",
      messageText: "Hi",
      receivedAt: "2026-12-25T00:00:00Z",
    });
    expect(tableCalls["accounts"]).toBe(2);
    expect(tableCalls["organization_entitlements"]).toBe(2);

    invalidateAccountLifecycleCache("org-a");
    const fakeAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    await scheduleAiVoiceCallForEnquiry({
      admin: fakeAdmin,
      accountId: "org-a",
      contactId: "contact-1",
      conversationId: "conv-1",
      phoneNumber: "+919876543210",
      contactName: "Test Lead",
    });
    expect(tableCalls["accounts"]).toBe(3);
  });

  it("ignores a mismatched-accountId preloadedAccess snapshot and re-checks the target organization", async () => {
    state.lockedModulesByOrg["org-a"] = [];
    state.lockedModulesByOrg["org-b"] = ["agents", "pipelines"];

    // Pass org-a's unlocked snapshot to org-b — must NOT trust org-a's snapshot
    const mismatchedSnapshot = {
      accountId: "org-a",
      active: true,
      lockedModules: new Set<CrmModuleId>(),
    };

    const logs = spyLogs();
    await dispatchInboundToAiReply({
      accountId: "org-b",
      conversationId: "conv-b",
      contactId: "contact-b",
      configOwnerUserId: "owner-b",
      preloadedAccess: mismatchedSnapshot,
    });
    expect(logs.text()).toContain("ACCOUNT_RESTRICTED_OR_FEATURE_LOCKED");
    logs.restore();
    expect(tableCalls["accounts"]).toBe(1);
    expect(tableCalls["organization_entitlements"]).toBe(1);

    invalidateAccountLifecycleCache("org-b");
    invalidateEntitlementCache("org-b");

    const leadAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    const leadRes = await processInboundLeadIntelligence({
      admin: leadAdmin,
      accountId: "org-b",
      userId: "owner-b",
      contactId: "contact-b",
      contactLabel: "Test Lead",
      conversationId: "conv-b",
      whatsappMessageId: "wamid-mismatch",
      messageText: "Hello",
      receivedAt: "2026-12-25T00:00:00Z",
      preloadedAccess: mismatchedSnapshot,
    });
    expect(leadRes).toEqual({ status: "disabled" });
    expect(tableCalls["accounts"]).toBe(2);
    expect(tableCalls["organization_entitlements"]).toBe(2);
  });

  it("enforces mid-flight organization suspension and entitlement revocation at the post-AI boundary", async () => {
    // Boundary A: AI auto-reply runs while org-a is active & unlocked
    const logs = spyLogs();
    await dispatchInboundToAiReply({
      accountId: "org-a",
      conversationId: "conv-1",
      contactId: "contact-1",
      configOwnerUserId: "owner-1",
    });
    expect(logs.text()).toContain("AI_CONFIG_NOT_FOUND");
    logs.restore();

    // Simulate org-a being suspended while Gemini was generating a reply
    state.accountActiveByOrg["org-a"] = {
      status: "suspended",
      activated_at: "2026-01-01T00:00:00Z",
      expires_at: null,
    };
    invalidateAccountLifecycleCache("org-a");

    // Boundary B: Fresh post-AI access resolution sees the suspension
    const [postActive1, postLocked1] = await Promise.all([
      isAccountActiveForBackground("org-a"),
      getAccountLockedModules("org-a"),
    ]);
    const postAiAccess1 = {
      accountId: "org-a",
      active: postActive1,
      lockedModules: postLocked1,
    };
    expect(postAiAccess1.active).toBe(false);

    const leadAdmin = createFakeAdminClient() as unknown as SupabaseClient;
    const leadRes1 = await processInboundLeadIntelligence({
      admin: leadAdmin,
      accountId: "org-a",
      userId: "owner-1",
      contactId: "contact-1",
      contactLabel: "Test Lead",
      conversationId: "conv-1",
      whatsappMessageId: "wamid-susp",
      messageText: "Interested",
      receivedAt: "2026-12-25T00:00:00Z",
      preloadedAccess: postAiAccess1,
    });
    expect(leadRes1).toEqual({ status: "disabled" });

    const voiceRes1 = await scheduleAiVoiceCallForEnquiry({
      admin: leadAdmin,
      accountId: "org-a",
      contactId: "contact-1",
      conversationId: "conv-1",
      phoneNumber: "+919876543210",
      contactName: "Test Lead",
      preloadedActive: postAiAccess1.active,
    });
    expect(voiceRes1).toEqual({ scheduled: false, reason: "ORGANIZATION_RESTRICTED" });

    // Simulate org-a active, but pipelines entitlement revoked while Gemini ran
    state.accountActiveByOrg["org-a"] = {
      status: "active",
      activated_at: "2026-01-01T00:00:00Z",
      expires_at: null,
    };
    state.lockedModulesByOrg["org-a"] = ["pipelines"];
    invalidateAccountLifecycleCache("org-a");
    invalidateEntitlementCache("org-a");

    const [postActive2, postLocked2] = await Promise.all([
      isAccountActiveForBackground("org-a"),
      getAccountLockedModules("org-a"),
    ]);
    const postAiAccess2 = {
      accountId: "org-a",
      active: postActive2,
      lockedModules: postLocked2,
    };
    expect(postAiAccess2.active).toBe(true);
    expect(postAiAccess2.lockedModules.has("pipelines")).toBe(true);

    const leadRes2 = await processInboundLeadIntelligence({
      admin: leadAdmin,
      accountId: "org-a",
      userId: "owner-1",
      contactId: "contact-1",
      contactLabel: "Test Lead",
      conversationId: "conv-1",
      whatsappMessageId: "wamid-revoked",
      messageText: "Interested",
      receivedAt: "2026-12-25T00:00:00Z",
      preloadedAccess: postAiAccess2,
    });
    expect(leadRes2).toEqual({ status: "disabled" });
  });
});
