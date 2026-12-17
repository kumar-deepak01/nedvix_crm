import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRequireRole, mockRequireModuleEnabled, mockCheckConversationAccess } = vi.hoisted(() => ({
  mockRequireRole: vi.fn(),
  mockRequireModuleEnabled: vi.fn(),
  mockCheckConversationAccess: vi.fn(),
}));

vi.mock("@/lib/auth/account", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/account")>(
    "@/lib/auth/account",
  );
  return {
    ...actual,
    requireRole: mockRequireRole,
  };
});

vi.mock("@/lib/platform/entitlements", async () => {
  const actual = await vi.importActual<typeof import("@/lib/platform/entitlements")>(
    "@/lib/platform/entitlements",
  );
  return {
    ...actual,
    requireModuleEnabled: mockRequireModuleEnabled,
  };
});

vi.mock("@/lib/auth/conversation-access", () => ({
  checkConversationAccess: mockCheckConversationAccess,
}));

import { FeatureLockedError } from "@/lib/platform/entitlements";
import {
  fetchAiAccountConfigSummary,
  invalidateAiAccountStatus,
} from "./account-status-cache";
import { POST as postAutoreplyToggle } from "@/app/api/ai/autoreply/[conversationId]/route";

describe("AI Agents Inbox Controls & Entitlement Regression", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateAiAccountStatus();
  });

  it("fetchAiAccountConfigSummary returns full summary when unlocked and locked=true on FEATURE_LOCKED", async () => {
    const unlockedFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        configured: true,
        is_active: true,
        auto_reply_enabled: true,
        auto_reply_max_per_conversation: 50,
      }),
    })) as unknown as typeof fetch;

    const summary = await fetchAiAccountConfigSummary("acc-1", unlockedFetch);
    expect(summary).toEqual({
      configured: true,
      isActive: true,
      autoReplyEnabled: true,
      autoReplyOn: true,
      maxPerConversation: 50,
      locked: false,
    });

    const lockedFetch = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ code: "FEATURE_LOCKED", module: "agents" }),
    })) as unknown as typeof fetch;

    const lockedSummary = await fetchAiAccountConfigSummary(
      "acc-locked",
      lockedFetch,
    );
    expect(lockedSummary.locked).toBe(true);
    expect(lockedSummary.autoReplyOn).toBe(false);
  });

  it("POST /api/ai/autoreply/[conversationId] enforces agents module lock", async () => {
    mockRequireRole.mockResolvedValue({
      supabase: {},
      accountId: "acc-1",
      userId: "owner-1",
      role: "owner",
    });
    mockRequireModuleEnabled.mockRejectedValue(new FeatureLockedError("agents"));

    const res = await postAutoreplyToggle(
      new Request("https://app.test/api/ai/autoreply/conv-1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: false }),
      }),
      { params: Promise.resolve({ conversationId: "conv-1" }) },
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("FEATURE_LOCKED");
    expect(body.module).toBe("agents");
  });

  it("POST /api/ai/autoreply/[conversationId] preserves counsellor assignment and resets counter when admin resumes AI", async () => {
    const updates: Array<Record<string, unknown>> = [];
    mockRequireModuleEnabled.mockResolvedValue(undefined);
    mockRequireRole.mockResolvedValue({
      supabase: {
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: "conv-1" }, error: null }),
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            updates.push(payload);
            return {
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            };
          },
        }),
      },
      accountId: "acc-1",
      userId: "owner-1",
      role: "owner",
    });
    mockCheckConversationAccess.mockResolvedValue({
      ok: true,
      assignedAgentId: "agent-1",
    });

    const res = await postAutoreplyToggle(
      new Request("https://app.test/api/ai/autoreply/conv-1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: false }),
      }),
      { params: Promise.resolve({ conversationId: "conv-1" }) },
    );

    expect(res.status).toBe(200);
    expect(updates[0]).toEqual({
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_handoff_summary: null,
    });
    expect(updates[0]).not.toHaveProperty("assigned_agent_id");
  });

  it("migration 083 fixes claim_ai_reply_slot for auto-assigned counsellor threads", () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/083_fix_claim_ai_reply_slot_auto_assign.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("BEGIN;");
    expect(sql).toContain("COMMIT;");
    expect(sql).toContain("AND ai_reply_count < max_replies");
    expect(sql).toContain("AND NOT ai_autoreply_disabled");
    expect(sql).not.toContain("AND assigned_agent_id IS NULL");
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) FROM PUBLIC, anon, authenticated",
    );
  });
});
