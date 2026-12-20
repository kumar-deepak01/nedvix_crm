import type { SupabaseClient } from "@supabase/supabase-js";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";

export interface IntegrationAutomationRule {
  id: string;
  account_id: string;
  name: string;
  is_enabled: boolean;
  trigger_event: string;
  conditions: {
    pipeline_id?: string;
    stage_id?: string;
    lead_temperature?: string;
  };
  actions: Array<{
    provider: string;
    action: string;
    config?: Record<string, unknown>;
  }>;
  delay_minutes: number;
  require_approval: boolean;
}

export function evaluateAutomationMatch(params: {
  rule: IntegrationAutomationRule;
  triggerEvent: string;
  pipelineId?: string | null;
  stageId?: string | null;
  leadTemperature?: string | null;
}): { matched: boolean; reason: string } {
  const { rule, triggerEvent, pipelineId, stageId, leadTemperature } = params;
  if (!rule.is_enabled) return { matched: false, reason: "Rule is disabled." };
  if (rule.trigger_event !== triggerEvent) {
    return { matched: false, reason: "Trigger event mismatch." };
  }
  if (rule.conditions?.pipeline_id && rule.conditions.pipeline_id !== pipelineId) {
    return { matched: false, reason: "Pipeline condition not met." };
  }
  if (rule.conditions?.stage_id && rule.conditions.stage_id !== stageId) {
    return { matched: false, reason: "Stage condition not met." };
  }
  if (
    rule.conditions?.lead_temperature &&
    rule.conditions.lead_temperature !== leadTemperature
  ) {
    return { matched: false, reason: "Temperature condition not met." };
  }
  return { matched: true, reason: "All automation conditions met." };
}

/**
 * Dry-run simulator for Simple Automation Builder (never executes external APIs).
 */
export function simulateIntegrationAutomation(params: {
  rules: IntegrationAutomationRule[];
  triggerEvent: string;
  pipelineId?: string | null;
  stageId?: string | null;
  leadTemperature?: string | null;
}) {
  return params.rules.map((rule) => {
    const res = evaluateAutomationMatch({
      rule,
      triggerEvent: params.triggerEvent,
      pipelineId: params.pipelineId,
      stageId: params.stageId,
      leadTemperature: params.leadTemperature,
    });
    return {
      ruleId: rule.id,
      ruleName: rule.name,
      matched: res.matched,
      reason: res.reason,
      plannedActions: res.matched ? rule.actions : [],
    };
  });
}

/**
 * Records matching automation actions into `integration_action_logs`
 * with atomic idempotency to prevent loops and duplicate executions.
 */
export async function queueMatchingIntegrationAutomations(params: {
  admin: SupabaseClient;
  accountId: string;
  triggerEvent: string;
  entityId: string;
  pipelineId?: string | null;
  stageId?: string | null;
  leadTemperature?: string | null;
  payload?: Record<string, unknown>;
  idempotencySuffix?: string;
}): Promise<{ queued: number }> {
  const active = await isAccountActiveForBackground(params.accountId);
  if (!active) return { queued: 0 };

  const { data: rules } = await params.admin
    .from("integration_automations")
    .select("*")
    .eq("account_id", params.accountId)
    .eq("is_enabled", true)
    .eq("trigger_event", params.triggerEvent);

  const list = (rules ?? []) as IntegrationAutomationRule[];
  if (list.length === 0) return { queued: 0 };

  let queued = 0;

  for (const rule of list) {
    const match = evaluateAutomationMatch({
      rule,
      triggerEvent: params.triggerEvent,
      pipelineId: params.pipelineId,
      stageId: params.stageId,
      leadTemperature: params.leadTemperature,
    });
    if (!match.matched) continue;

    const scheduledAt =
      rule.delay_minutes > 0
        ? new Date(Date.now() + rule.delay_minutes * 60_000).toISOString()
        : new Date().toISOString();

    for (const act of rule.actions ?? []) {
      const suffix = params.idempotencySuffix ? `:${params.idempotencySuffix}` : "";
      const idem = `auto:${rule.id}:${act.provider}:${params.entityId}${suffix}`;
      const { data: inserted } = await params.admin
        .from("integration_action_logs")
        .upsert(
          {
            account_id: params.accountId,
            provider: act.provider,
            event_type: params.triggerEvent,
            action_type: "integration_automation",
            entity_id: params.entityId,
            idempotency_key: idem,
            status: "pending",
            scheduled_at: scheduledAt,
            payload: {
              ...(params.payload ?? {}),
              rule_id: rule.id,
              rule_name: rule.name,
              action: act.action,
              action_config: act.config ?? {},
              require_approval: rule.require_approval,
            },
            payload_summary: { action: act.action, rule_name: rule.name },
          },
          { onConflict: "account_id,provider,idempotency_key", ignoreDuplicates: true },
        )
        .select("id")
        .maybeSingle();
      if (inserted) queued += 1;
    }
  }

  return { queued };
}
