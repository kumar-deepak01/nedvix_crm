-- Rollback for 091_billing_payroll_advanced.sql
BEGIN;

DROP FUNCTION IF EXISTS public.reserve_payroll_payout(UUID, UUID, UUID, TEXT, JSONB, TEXT);
DROP FUNCTION IF EXISTS public.next_billing_employee_code(UUID);

DROP TABLE IF EXISTS public.payroll_payouts;
DROP TABLE IF EXISTS public.payroll_whatsapp_deliveries;
DROP TABLE IF EXISTS public.billing_payment_links;
DROP TABLE IF EXISTS public.billing_razorpay_configs;

ALTER TABLE public.billing_payments
  DROP COLUMN IF EXISTS refunded_at,
  DROP COLUMN IF EXISTS refund_status,
  DROP COLUMN IF EXISTS refund_amount,
  DROP COLUMN IF EXISTS receipt_number,
  DROP COLUMN IF EXISTS razorpay_order_id,
  DROP COLUMN IF EXISTS razorpay_payment_id;

ALTER TABLE public.payroll_salary_slips
  DROP COLUMN IF EXISTS whatsapp_delivery_status,
  DROP COLUMN IF EXISTS advance_deduction,
  DROP COLUMN IF EXISTS overtime_amount,
  DROP COLUMN IF EXISTS commission_amount,
  DROP COLUMN IF EXISTS paid_leave_days,
  DROP COLUMN IF EXISTS half_days,
  DROP COLUMN IF EXISTS sessions_count,
  DROP COLUMN IF EXISTS hours_worked,
  DROP COLUMN IF EXISTS rate_used,
  DROP COLUMN IF EXISTS salary_type;

ALTER TABLE public.payroll_employees
  DROP COLUMN IF EXISTS upi_id,
  DROP COLUMN IF EXISTS commission_rate,
  DROP COLUMN IF EXISTS salary_rate,
  DROP COLUMN IF EXISTS salary_type,
  DROP COLUMN IF EXISTS whatsapp_verified,
  DROP COLUMN IF EXISTS whatsapp_consent,
  DROP COLUMN IF EXISTS whatsapp_number,
  DROP COLUMN IF EXISTS whatsapp_country_code;

ALTER TABLE public.billing_settings
  DROP COLUMN IF EXISTS employee_next_seq,
  DROP COLUMN IF EXISTS monthly_proration_policy,
  DROP COLUMN IF EXISTS salary_slip_template_name,
  DROP COLUMN IF EXISTS auto_send_salary_slip_whatsapp;

COMMIT;
