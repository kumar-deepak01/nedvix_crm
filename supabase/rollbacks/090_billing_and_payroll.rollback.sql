-- ============================================================
-- Rollback for 090_billing_and_payroll.sql
-- ============================================================

BEGIN;

DROP FUNCTION IF EXISTS public.record_billing_invoice_payment(UUID, UUID, UUID, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.next_billing_document_number(UUID, TEXT);

DROP TABLE IF EXISTS public.billing_document_audit_logs;
DROP TABLE IF EXISTS public.billing_permissions;
DROP TABLE IF EXISTS public.payroll_salary_slip_items;
DROP TABLE IF EXISTS public.payroll_salary_slips;
DROP TABLE IF EXISTS public.payroll_salary_components;
DROP TABLE IF EXISTS public.payroll_employees;
DROP TABLE IF EXISTS public.billing_payments;
DROP TABLE IF EXISTS public.billing_invoice_items;
DROP TABLE IF EXISTS public.billing_invoices;
DROP TABLE IF EXISTS public.billing_items;
DROP TABLE IF EXISTS public.billing_settings;

COMMIT;
