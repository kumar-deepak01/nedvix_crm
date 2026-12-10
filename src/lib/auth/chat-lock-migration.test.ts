import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrationSql = readFileSync(
  join(process.cwd(), "supabase", "migrations", "065_chat_lock.sql"),
  "utf8",
);
const rollbackSql = readFileSync(
  join(process.cwd(), "supabase", "rollbacks", "065_chat_lock.rollback.sql"),
  "utf8",
);

describe("065_chat_lock migration", () => {
  it("defines can_access_conversation as STABLE SECURITY DEFINER with fixed search_path", () => {
    expect(migrationSql).toMatch(/CREATE OR REPLACE FUNCTION public\.can_access_conversation\(p_conversation_id UUID\)/i);
    expect(migrationSql).toMatch(/SECURITY DEFINER/i);
    expect(migrationSql).toMatch(/SET search_path = public/i);
    expect(migrationSql).toMatch(/v_role IN \('owner', 'admin', 'viewer'\)/i);
    expect(migrationSql).toMatch(/v_role = 'agent' AND v_assigned_agent_id = auth\.uid\(\)/i);
  });

  it("updates RLS on conversations, messages, message_reactions, and flow_runs", () => {
    expect(migrationSql).toMatch(/CREATE POLICY conversations_select ON conversations FOR SELECT\s+USING \(can_access_conversation\(id\)\)/i);
    expect(migrationSql).toMatch(/CREATE POLICY messages_select ON messages FOR SELECT\s+USING \(can_access_conversation\(conversation_id\)\)/i);
    expect(migrationSql).toMatch(/CREATE POLICY message_reactions_select ON message_reactions FOR SELECT/i);
    expect(migrationSql).toMatch(/CREATE POLICY flow_runs_select ON flow_runs FOR SELECT/i);
  });

  it("enforces admin-only assignment on INSERT and UPDATE while allowing service_role (auth.uid() IS NULL)", () => {
    expect(migrationSql).toMatch(/CREATE TRIGGER enforce_conversation_assignment_admin_trg\s+BEFORE INSERT OR UPDATE ON conversations/i);
    expect(migrationSql).toMatch(/IF auth\.uid\(\) IS NOT NULL THEN/i);
    expect(migrationSql).toMatch(/NOT is_account_member\(NEW\.account_id, 'admin'\)/i);
    expect(migrationSql).toMatch(/RAISE EXCEPTION 'Only owner or admin can assign conversations'/i);
  });

  it("defines list_locked_conversations returning only metadata and empty for non-agents", () => {
    expect(migrationSql).toMatch(/CREATE OR REPLACE FUNCTION public\.list_locked_conversations\(\)/i);
    expect(migrationSql).toMatch(/SELECT c\.id, c\.assigned_agent_id, c\.last_message_at, c\.status/i);
    expect(migrationSql).toMatch(/v_role <> 'agent'/i);
    expect(migrationSql).not.toMatch(/c\.contact_id|contacts\.phone|last_message_text/i);
  });

  it("ships a rollback that restores 017 policies and drops 065 functions/trigger", () => {
    expect(rollbackSql).toMatch(/DROP TRIGGER IF EXISTS enforce_conversation_assignment_admin_trg ON conversations/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.list_locked_conversations\(\)/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.can_access_conversation\(UUID\)/i);
    expect(rollbackSql).toMatch(/CREATE POLICY conversations_select ON conversations FOR SELECT USING \(is_account_member\(account_id\)\)/i);
  });
});
