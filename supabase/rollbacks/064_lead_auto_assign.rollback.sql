-- ============================================================
-- Rollback for 064_lead_auto_assign.sql
-- Preserves all conversations, messages, contacts, and existing assignments.
-- ============================================================

REVOKE ALL ON FUNCTION public.assign_next_agent(UUID) FROM service_role;
DROP FUNCTION IF EXISTS public.assign_next_agent(UUID);

DROP TABLE IF EXISTS lead_assignment_state;

DELETE FROM notifications WHERE type = 'unassigned_lead';
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned'));

DROP TRIGGER IF EXISTS enforce_account_auto_assign_column_trg ON accounts;
DROP FUNCTION IF EXISTS public.enforce_account_auto_assign_column();

ALTER TABLE profiles
  DROP COLUMN IF EXISTS accepts_leads;

ALTER TABLE accounts
  DROP COLUMN IF EXISTS auto_assign_enabled;
