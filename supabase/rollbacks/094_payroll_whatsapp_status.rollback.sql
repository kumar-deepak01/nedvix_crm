-- Rollback for 094_payroll_whatsapp_status.sql
BEGIN;

DROP INDEX IF EXISTS public.idx_payroll_wa_deliveries_wamid;

ALTER TABLE public.payroll_whatsapp_deliveries
  DROP COLUMN IF EXISTS error_code,
  DROP COLUMN IF EXISTS read_at,
  DROP COLUMN IF EXISTS submitted_at;

COMMIT;
