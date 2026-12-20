import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  buildSheetRowValues,
  sanitizeSheetCell,
} from "./google-sheets/service";
import {
  captureGoogleClickAttribution,
  verifyGoogleAdsConnection,
} from "./google-ads/service";
import { validateSafeOutboundUrl } from "./core/safe-http";
import { filterAllowedFields } from "./custom-webhooks/service";
import {
  processVerifiedRazorpayEvent,
  verifyRazorpayWebhookSignature,
} from "./razorpay/service";
import {
  initiateAiVoiceCall,
  maskPhoneNumber,
  renderSafeVoiceTemplate,
} from "./ai-voice/service";
import {
  simulateIntegrationAutomation,
  type IntegrationAutomationRule,
} from "./core/automations";

vi.mock("@/lib/platform/lifecycle", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/platform/lifecycle")>();
  return {
    ...actual,
    isAccountActiveForBackground: vi.fn().mockResolvedValue(true),
  };
});

describe("Google Sheets Safety & Row Mapping", () => {
  it("prevents spreadsheet formula injection", () => {
    expect(sanitizeSheetCell("=CMD('calc')")).toBe("'=CMD('calc')");
    expect(sanitizeSheetCell("+1+2")).toBe("'+1+2");
    expect(sanitizeSheetCell("-100")).toBe("'-100");
    expect(sanitizeSheetCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(sanitizeSheetCell("Rahul Sharma")).toBe("Rahul Sharma");
  });

  it("maps CRM fields deterministically to configured columns", () => {
    const row = buildSheetRowValues(
      { lead_id: "L1", contact_name: "Amit", deal_value: 5000 },
      { A: "lead_id", C: "contact_name", D: "deal_value" },
    );
    expect(row).toEqual(["L1", "", "Amit", 5000]);
  });
});

describe("Google Ads Attribution & Validation", () => {
  it("never fabricates missing Google click IDs", async () => {
    const insert = vi.fn();
    const admin = { from: () => ({ insert }) } as never;
    const res = await captureGoogleClickAttribution({
      admin,
      accountId: "acc-1",
      contactId: "c-1",
    });
    expect(res.captured).toBe(false);
    expect(insert).not.toHaveBeenCalled();
  });

  it("rejects malformed Google Ads Customer IDs", async () => {
    const admin = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null }),
            }),
          }),
        }),
      }),
    } as never;
    const res = await verifyGoogleAdsConnection({
      admin,
      accountId: "acc-1",
      customerId: "123",
      developerToken: "dev",
    });
    expect(res.ok).toBe(false);
  });
});

describe("Custom Webhooks & Make Security", () => {
  it("blocks loopback, metadata, and private IP destinations (SSRF)", async () => {
    expect((await validateSafeOutboundUrl("http://127.0.0.1:8080/hook")).ok).toBe(
      false,
    );
    expect((await validateSafeOutboundUrl("http://169.254.169.254/latest")).ok).toBe(
      false,
    );
    expect((await validateSafeOutboundUrl("http://10.0.0.5/internal")).ok).toBe(
      false,
    );
  });

  it("strips conversation transcripts and internal prompts from webhook payloads", () => {
    const filtered = filterAllowedFields(
      {
        lead_id: "d-1",
        messages: ["secret chat"],
        transcript: "full chat",
        ai_prompt: "system prompt",
      },
      [],
    );
    expect(filtered).toEqual({ lead_id: "d-1" });
  });
});

describe("Razorpay Signature & Payment Lifecycle", () => {
  it("verifies official X-Razorpay-Signature HMAC-SHA256", () => {
    const secret = "rzp_wh_secret_123";
    const body = JSON.stringify({ event: "payment_link.paid" });
    const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");

    expect(
      verifyRazorpayWebhookSignature({
        rawBody: body,
        signatureHeader: sig,
        webhookSecret: secret,
      }),
    ).toBe(true);
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: body,
        signatureHeader: "bad_sig",
        webhookSecret: secret,
      }),
    ).toBe(false);
  });

  it("handles partially_paid and refund events cleanly", async () => {
    const update = vi.fn().mockReturnValue({ eq: async () => ({ error: null }) });
    const admin = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "pl-1",
                  account_id: "acc-1",
                  amount_minor: 50000,
                  currency: "INR",
                  status: "created",
                },
              }),
            }),
          }),
        }),
        update,
      }),
    } as never;

    const partial = await processVerifiedRazorpayEvent({
      admin,
      accountId: "acc-1",
      event: "payment_link.partially_paid",
      payload: { payment_link: { entity: { id: "plink_1", amount_paid: 20000 } } },
    });
    expect(partial).toEqual({ ok: true, status: "partially_paid" });

    const refund = await processVerifiedRazorpayEvent({
      admin,
      accountId: "acc-1",
      event: "refund.processed",
      payload: { refund: { entity: { payment_id: "pay_1" } } },
    });
    expect(refund).toEqual({ ok: true, status: "refunded" });
  });
});

describe("Provider-Independent AI Voice Calling", () => {
  it("renders safe JSON templates without evaluating code", () => {
    const rendered = renderSafeVoiceTemplate(
      {
        request_id: "{{request_id}}",
        customer_name: "{{contact_name}}",
        nested: { stage: "{{pipeline_stage}}" },
      },
      {
        request_id: "req-1",
        agent_id: "ag-1",
        assistant_id: "",
        phone_number: "+919876543210",
        contact_name: "Priya",
        lead_id: "d-1",
        contact_id: "c-1",
        assigned_agent: "",
        pipeline_name: "",
        pipeline_stage: "Qualified",
        lead_temperature: "hot",
        lead_source: "whatsapp",
        conversation_goal: "",
        language: "en",
        appointment_time: "",
      },
    );
    expect(rendered).toEqual({
      request_id: "req-1",
      customer_name: "Priya",
      nested: { stage: "Qualified" },
    });
  });

  it("refuses calls without explicit verifiable calling consent", async () => {
    const res = await initiateAiVoiceCall({
      admin: {} as never,
      accountId: "acc-1",
      contactId: "c-1",
      phoneNumber: "+919876543210",
      contactName: "Priya",
      consentVerified: false,
      consentSource: "whatsapp_message",
    });
    expect(res).toEqual({
      initiated: false,
      reason: "EXPLICIT_CALLING_CONSENT_REQUIRED",
    });
    expect(maskPhoneNumber("+919876543210")).toBe("********3210");
  });
});

describe("Simple Integration Automation Simulator", () => {
  it("simulates matching rules without external network calls", () => {
    const rules: IntegrationAutomationRule[] = [
      {
        id: "r1",
        account_id: "acc-1",
        name: "New Admission Lead → Google Sheets",
        is_enabled: true,
        trigger_event: "lead.created",
        conditions: { pipeline_id: "pipe-edu" },
        actions: [{ provider: "google_sheets", action: "upsert_row" }],
        delay_minutes: 0,
        require_approval: false,
      },
    ];

    const res = simulateIntegrationAutomation({
      rules,
      triggerEvent: "lead.created",
      pipelineId: "pipe-edu",
    });
    expect(res[0].matched).toBe(true);
    expect(res[0].plannedActions).toHaveLength(1);
  });
});
