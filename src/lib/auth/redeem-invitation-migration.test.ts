import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrationsDir = join(process.cwd(), "supabase", "migrations");

const migrations = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join(migrationsDir, name), "utf8") }));

const tablesWithoutDomainData = new Set([
  "profiles",
  "account_invitations",
  "member_presence",
  "pending_message_statuses",
  "lead_assignment_state",
  "calendar_event_types",
  "calendar_event_history",
  "appointment_message_templates",
  "appointment_notification_rules",
  "appointment_notification_logs",
  "lead_intelligence_settings",
  "lead_classification_history",
  "lead_intelligence_rules",
  "lead_intelligence_events",
  "lead_followups",
  "lead_scheduled_jobs",
  "lead_notification_dedupe",
  "lead_ai_analysis_windows",
  "lead_ai_usage_daily",
  "account_owner_activations",
  "organization_entitlements",
  "organization_usage_snapshots",
  "organization_integrations",
  "whatsapp_ad_attributions",
  "integration_conversion_events",
  "integration_audit_logs",
  "conversation_goals",
  "conversation_goal_completions",
  "conversion_rules",
  "conversion_business_events",
  "integration_oauth_states",
  "integration_sync_mappings",
  "integration_payment_links",
  "integration_click_attributions",
  "ai_voice_calls",
  "integration_automations",
  "integration_action_logs",
  "integration_calendar_watches",
  "billing_settings",
  "billing_items",
  "billing_invoices",
  "billing_invoice_items",
  "billing_payments",
  "payroll_employees",
  "payroll_salary_components",
  "payroll_salary_slips",
  "payroll_salary_slip_items",
  "billing_permissions",
  "billing_document_audit_logs",
  "billing_razorpay_configs",
  "billing_payment_links",
  "payroll_whatsapp_deliveries",
  "payroll_payouts",
  "workforce_portals",
  "workforce_access",
  "workforce_days",
  "workforce_events",
  "workforce_limits",
]);

function accountScopedTables(): Set<string> {
  const tables = new Set<string>();
  const accountForeignKey = /\baccount_id\s+uuid\b[^,;]*references\s+(?:public\.)?accounts\s*\(\s*id\s*\)/i;
  const tableName = /(?:create\s+table(?:\s+if\s+not\s+exists)?|alter\s+table)\s+(?:public\.)?(\w+)/i;
  for (const { sql } of migrations) {
    for (const statement of sql.split(";")) {
      if (!accountForeignKey.test(statement)) continue;
      const match = statement.match(tableName);
      if (match) tables.add(match[1].toLowerCase());
    }
  }
  return tables;
}

function latestFunctionBody(functionName: string): string {
  const header = new RegExp(`create\\s+or\\s+replace\\s+function\\s+public\\.${functionName}\\s*\\(`, "i");
  const latest = migrations.filter(({ sql }) => header.test(sql)).at(-1);
  if (!latest) throw new Error(`${functionName} is not defined in any migration`);
  const start = latest.sql.search(header);
  const bodyStart = latest.sql.indexOf("$$", start);
  const bodyEnd = latest.sql.indexOf("$$", bodyStart + 2);
  return latest.sql.slice(bodyStart + 2, bodyEnd);
}

describe("redeem_invitation migration", () => {
  const body = latestFunctionBody("redeem_invitation");

  it("finds the account-scoped tables it is meant to guard", () => {
    const tables = accountScopedTables();
    expect(tables).toContain("contacts");
    expect(tables).toContain("api_keys");
    expect(tables).toContain("quick_replies");
  });

  it("checks every account-scoped table for data before deleting the old account", () => {
    const missing = [...accountScopedTables()]
      .filter((table) => !tablesWithoutDomainData.has(table))
      .filter((table) => !new RegExp(`from\\s+${table}\\s+where\\s+account_id\\s*=\\s*v_old_account_id`, "i").test(body));
    expect(missing).toEqual([]);
  });

  it("refuses when the old account has other members", () => {
    expect(body).toMatch(/from\s+profiles\s+where\s+account_id\s*=\s*v_old_account_id\s+and\s+user_id\s*<>\s*v_caller_id/i);
  });
});

describe("member RPC migrations", () => {
  it.each(["set_member_role", "remove_account_member", "transfer_account_ownership"])(
    "%s locks the caller and target profiles in user_id order",
    (functionName) => {
      expect(latestFunctionBody(functionName)).toMatch(
        /from\s+profiles\s+where\s+user_id\s+in\s*\(\s*auth\.uid\(\),\s*p_\w+\s*\)\s+order\s+by\s+user_id\s+for\s+update/i,
      );
    },
  );
});
