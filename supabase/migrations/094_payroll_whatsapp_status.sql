-- ============================================================
-- 094_payroll_whatsapp_status.sql
--
-- Additive migration for accurate Meta WhatsApp delivery
-- lifecycle tracking on payroll salary slips:
--   - Supports not_sent, queued, submitted, sent, delivered,
--     read, failed, unconfirmed
--   - Adds submitted_at, read_at, error_code columns
--   - Indexes provider_message_id for webhook lookups
-- ============================================================

BEGIN;

ALTER TABLE public.payroll_salary_slips
  DROP CONSTRAINT IF EXISTS payroll_salary_slips_whatsapp_delivery_status_check;

ALTER TABLE public.payroll_salary_slips
  ADD CONSTRAINT payroll_salary_slips_whatsapp_delivery_status_check
  CHECK (whatsapp_delivery_status IN (
    'not_sent', 'queued', 'submitted', 'sent', 'delivered', 'read', 'failed', 'unconfirmed'
  ));

ALTER TABLE public.payroll_whatsapp_deliveries
  DROP CONSTRAINT IF EXISTS payroll_whatsapp_deliveries_status_check;

ALTER TABLE public.payroll_whatsapp_deliveries
  ADD CONSTRAINT payroll_whatsapp_deliveries_status_check
  CHECK (status IN (
    'queued', 'submitted', 'sent', 'delivered', 'read', 'failed', 'unconfirmed'
  ));

ALTER TABLE public.payroll_whatsapp_deliveries
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS error_code TEXT;

CREATE INDEX IF NOT EXISTS idx_payroll_wa_deliveries_wamid
  ON public.payroll_whatsapp_deliveries (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

COMMIT;
