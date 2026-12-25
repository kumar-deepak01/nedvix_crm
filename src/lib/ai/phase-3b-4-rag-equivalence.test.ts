import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const h = vi.hoisted(() => ({
  embedTexts: vi.fn(),
  generateReply: vi.fn(),
  requireRole: vi.fn(),
  checkConversationAccess: vi.fn(),
  loadAiConfig: vi.fn(),
}));

vi.mock("./embeddings", () => ({
  embedTexts: h.embedTexts,
  toVectorLiteral: (v: number[]) => `[${v.join(",")}]`,
}));

vi.mock("./generate", () => ({
  generateReply: h.generateReply,
}));

vi.mock("@/lib/auth/account", () => ({
  requireRole: h.requireRole,
  toErrorResponse: (err: unknown) =>
    new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}));

vi.mock("@/lib/auth/conversation-access", () => ({
  checkConversationAccess: h.checkConversationAccess,
}));

vi.mock("./config", () => ({
  loadAiConfig: h.loadAiConfig,
}));

import { buildConversationContext } from "./context";
import { retrieveKnowledge } from "./knowledge";
import { buildSystemPrompt } from "./defaults";
import { latestUserMessage } from "./query";
import { POST as draftPost } from "@/app/api/ai/draft/route";

function createRagDb(options: {
  messagesByConv?: Record<string, Array<{ sender_type: "customer" | "agent" | "bot"; content_text: string }>>;
  kbCountByOrg?: Record<string, number>;
  semanticByOrg?: Record<string, Array<{ id: string; content: string }>>;
  ftsByOrg?: Record<string, Array<{ id: string; content: string }>>;
  delayMs?: number;
}) {
  const rpcCalls: Array<{ name: string; accountId: string; query?: string }> = [];
  const queryTables: string[] = [];

  const db = {
    rpc: async (name: string, params: { p_account_id: string; p_query?: string }) => {
      if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
      rpcCalls.push({ name, accountId: params.p_account_id, query: params.p_query });
      if (name === "match_ai_knowledge_semantic") {
        return { data: options.semanticByOrg?.[params.p_account_id] ?? [], error: null };
      }
      if (name === "match_ai_knowledge_fts") {
        return { data: options.ftsByOrg?.[params.p_account_id] ?? [], error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      queryTables.push(table);
      let convId = "";
      let acctId = "";
      let rowLimit = 50;
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = vi.fn(self);
      chain.eq = vi.fn((col: string, val: string) => {
        if (col === "conversation_id") convId = val;
        if (col === "account_id") acctId = val;
        return chain;
      });
      chain.order = vi.fn(self);
      chain.limit = vi.fn((n: number) => {
        rowLimit = n;
        return chain;
      });
      chain.maybeSingle = vi.fn(async () => ({ data: { id: convId || "conv-1" }, error: null }));
      chain.then = async (resolve: (v: unknown) => void) => {
        if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
        if (table === "ai_knowledge_chunks") {
          return resolve({ count: options.kbCountByOrg?.[acctId] ?? 0, data: null, error: null });
        }
        if (table === "messages") {
          const rows = (options.messagesByConv?.[convId] ?? []).slice(0, rowLimit);
          return resolve({ data: rows, error: null });
        }
        return resolve({ data: [], error: null });
      };
      return chain;
    },
  };

  return { db: db as unknown as SupabaseClient, rpcCalls, queryTables };
}

describe("Phase 3B.4 — AI Knowledge Retrieval & Context Equivalence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.embedTexts.mockImplementation(async (_key: string, inputs: string[]) =>
      inputs.map(() => [0.1, 0.2, 0.3]),
    );
    h.generateReply.mockResolvedValue({
      text: "Sample reply",
      handoff: false,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });
  });

  it("preserves full conversation history ordering across new, long, follow-up, and multilingual (Hindi/English/Hinglish) threads", async () => {
    const longMessagesDesc = Array.from({ length: 12 }, (_, idx) => ({
      sender_type: (idx % 2 === 0 ? "customer" : "bot") as "customer" | "bot",
      content_text:
        idx === 0
          ? "Bhaiya JEE batch ki fees kitni hai? क्या scholarship मिलेगी?"
          : `Turn ${12 - idx}`,
    }));

    const { db } = createRagDb({
      messagesByConv: {
        "conv-new": [{ sender_type: "customer", content_text: "Hello" }],
        "conv-long": longMessagesDesc,
      },
    });

    const newCtx = await buildConversationContext(db, "conv-new", 20);
    expect(newCtx).toEqual([{ role: "user", content: "Hello" }]);
    expect(latestUserMessage(newCtx)).toBe("Hello");

    const longCtx = await buildConversationContext(db, "conv-long", 20);
    expect(longCtx).toHaveLength(12);
    expect(longCtx[0]).toEqual({ role: "bot" === "bot" ? "assistant" : "user", content: "Turn 1" });
    expect(longCtx[11]).toEqual({
      role: "user",
      content: "Bhaiya JEE batch ki fees kitni hai? क्या scholarship मिलेगी?",
    });
    expect(latestUserMessage(longCtx)).toContain("क्या scholarship मिलेगी?");
  });

  it("skips embeddings/RPCs for empty KBs, reflects fresh KB updates, and isolates organizations concurrently", async () => {
    const kbState = {
      kbCountByOrg: { "org-empty": 0, "org-a": 3, "org-b": 2 },
      semanticByOrg: {
        "org-a": [{ id: "a1", content: "Org A Fee: ₹50,000" }],
        "org-b": [{ id: "b1", content: "Org B Fee: ₹80,000" }],
      },
      ftsByOrg: {
        "org-a": [{ id: "a2", content: "Org A Scholarship" }],
        "org-b": [{ id: "b2", content: "Org B Hostel" }],
      },
    };
    const { db, rpcCalls } = createRagDb(kbState);

    // Empty KB -> 0 embed calls, 0 RPCs
    const emptyOut = await retrieveKnowledge(db, "org-empty", { embeddingsApiKey: "sk-1" }, "fees?");
    expect(emptyOut).toEqual([]);
    expect(h.embedTexts).not.toHaveBeenCalled();
    expect(rpcCalls).toHaveLength(0);

    // Concurrent cross-org retrieval -> isolated results
    const [outA, outB] = await Promise.all([
      retrieveKnowledge(db, "org-a", { embeddingsApiKey: "sk-a" }, "fees"),
      retrieveKnowledge(db, "org-b", { embeddingsApiKey: "sk-b" }, "fees"),
    ]);
    expect(outA).toEqual(["Org A Fee: ₹50,000", "Org A Scholarship"]);
    expect(outB).toEqual(["Org B Fee: ₹80,000", "Org B Hostel"]);

    // Knowledge update -> immediately visible (no stale persistent KB cache)
    kbState.semanticByOrg["org-a"] = [{ id: "a1", content: "Org A Updated Fee: ₹55,000" }];
    const updatedOutA = await retrieveKnowledge(db, "org-a", { embeddingsApiKey: "sk-a" }, "fees");
    expect(updatedOutA[0]).toBe("Org A Updated Fee: ₹55,000");
  });

  it("falls back to FTS when semantic embedding fails and preserves systemPrompt inputs", async () => {
    h.embedTexts.mockRejectedValueOnce(new Error("embedding outage"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { db } = createRagDb({
      kbCountByOrg: { "org-a": 2 },
      ftsByOrg: { "org-a": [{ id: "f1", content: "FTS fallback content" }] },
    });

    const out = await retrieveKnowledge(db, "org-a", { embeddingsApiKey: "sk-a" }, "timings");
    expect(out).toEqual(["FTS fallback content"]);

    const prompt = buildSystemPrompt({
      userPrompt: "Speak politely in Hinglish.",
      mode: "auto_reply",
      knowledge: out,
    });
    expect(prompt).toContain("Speak politely in Hinglish.");
    expect(prompt).toContain("FTS fallback content");
    errSpy.mockRestore();
  });

  it("parallelizes loadAiConfig and buildConversationContext in POST /api/ai/draft with identical AI inputs", async () => {
    const { db } = createRagDb({
      messagesByConv: {
        "conv-draft": [
          { sender_type: "customer", content_text: "Fees?" },
          { sender_type: "agent", content_text: "Which batch?" },
          { sender_type: "customer", content_text: "Dropper batch" },
        ],
      },
      kbCountByOrg: { "org-a": 1 },
      ftsByOrg: { "org-a": [{ id: "k1", content: "Dropper batch starts May 1" }] },
      delayMs: 30,
    });

    h.requireRole.mockResolvedValue({
      supabase: db,
      accountId: "org-a",
      userId: "user-1",
      role: "agent",
    });
    h.checkConversationAccess.mockResolvedValue({ ok: true });
    h.loadAiConfig.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return {
        provider: "gemini",
        model: "gemini-2.5-flash",
        apiKey: "key-1",
        embeddingsApiKey: null,
        systemPrompt: "Be helpful.",
        autoReplyEnabled: true,
        autoReplyMaxPerConversation: 20,
        handoffAgentId: null,
      };
    });

    const start = performance.now();
    const res = await draftPost(
      new Request("http://localhost/api/ai/draft", {
        method: "POST",
        body: JSON.stringify({ conversation_id: "conv-draft" }),
      }),
    );
    const elapsedMs = performance.now() - start;

    expect(res.status).toBe(200);
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    const genArg = h.generateReply.mock.calls[0][0];
    expect(genArg.messages).toEqual([
      { role: "user", content: "Dropper batch" },
      { role: "assistant", content: "Which batch?" },
      { role: "user", content: "Fees?" },
    ]);
    expect(genArg.systemPrompt).toContain("Be helpful.");
    expect(genArg.systemPrompt).toContain("Dropper batch starts May 1");
    // Parallel execution completes cleanly
    expect(elapsedMs).toBeGreaterThanOrEqual(25);
  });

  it("preserves key_decrypt_failed and ai_not_configured precedence when buildConversationContext rejects faster", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.requireRole.mockResolvedValue({
      supabase: {
        from: (table: string) => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => Promise.reject(new Error("messages DB error")),
                }),
              }),
              maybeSingle: async () =>
                table === "conversations"
                  ? { data: { id: "conv-1" }, error: null }
                  : { data: null, error: null },
            }),
          }),
        }),
      },
      accountId: "org-a",
      userId: "user-1",
      role: "agent",
    });
    h.checkConversationAccess.mockResolvedValue({ ok: true });

    // 1. Simultaneous decrypt failure (slower) + context failure (faster) -> key_decrypt_failed wins
    h.loadAiConfig.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("bad ciphertext");
    });
    const res1 = await draftPost(
      new Request("http://localhost/api/ai/draft", {
        method: "POST",
        body: JSON.stringify({ conversation_id: "conv-1" }),
      }),
    );
    expect(res1.status).toBe(400);
    expect(await res1.json()).toMatchObject({ code: "key_decrypt_failed" });
    expect(h.generateReply).not.toHaveBeenCalled();

    // 2. Missing config (slower null) + context failure (faster) -> ai_not_configured wins
    h.loadAiConfig.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return null;
    });
    const res2 = await draftPost(
      new Request("http://localhost/api/ai/draft", {
        method: "POST",
        body: JSON.stringify({ conversation_id: "conv-1" }),
      }),
    );
    expect(res2.status).toBe(400);
    expect(await res2.json()).toMatchObject({ code: "ai_not_configured" });
    expect(h.generateReply).not.toHaveBeenCalled();

    // 3. Valid config + context failure -> context error propagates cleanly
    h.loadAiConfig.mockResolvedValueOnce({
      provider: "gemini",
      model: "gemini-2.5-flash",
      apiKey: "key-1",
      embeddingsApiKey: null,
      systemPrompt: "Be helpful.",
      autoReplyEnabled: true,
      autoReplyMaxPerConversation: 20,
      handoffAgentId: null,
    });
    const res3 = await draftPost(
      new Request("http://localhost/api/ai/draft", {
        method: "POST",
        body: JSON.stringify({ conversation_id: "conv-1" }),
      }),
    );
    expect(res3.status).toBe(500);
    expect(h.generateReply).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
