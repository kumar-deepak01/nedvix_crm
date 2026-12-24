-- ============================================================
-- 091_billing_payroll_advanced.sql
--
-- Additive extension to 090_billing_and_payroll.sql:
--   - Flexible salary types, proration policy, WhatsApp consent & auto-send
--   - Isolated salary slip WhatsApp delivery tracking
--   - Org-isolated encrypted Razorpay & RazorpayX credentials
--   - Invoice payment links, refund tracking, and RazorpayX payouts
-- ============================================================

BEGIN;

-- 1. Extend billing_settings
ALTER TABLE public.billing_settings
  ADD COLUMN IF NOT EXISTS auto_send_salary_slip_whatsapp BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS salary_slip_template_name TEXT,
  ADD COLUMN IF NOT EXISTS monthly_proration_policy TEXT NOT NULL DEFAULT 'calendar_days'
    CHECK (monthly_proration_policy IN ('calendar_days', 'fixed_30', 'working_days')),
  ADD COLUMN IF NOT EXISTS employee_next_seq INTEGER NOT NULL DEFAULT 101;

-- 2. Extend payroll_employees
ALTER TABLE public.payroll_employees
  ADD COLUMN IF NOT EXISTS whatsapp_country_code TEXT NOT NULL DEFAULT '+91',
  ADD COLUMN IF NOT EXISTS whatsapp_number TEXT,
  ADD COLUMN IF NOT EXISTS whatsapp_consent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS salary_type TEXT NOT NULL DEFAULT 'fixed_monthly'
    CHECK (salary_type IN (
      'fixed_monthly', 'daily', 'hourly', 'per_session',
      'internship_stipend', 'commission', 'fixed_plus_commission', 'custom'
    )),
  ADD COLUMN IF NOT EXISTS salary_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS commission_rate NUMERIC(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS upi_id TEXT;

-- 3. Extend payroll_salary_slips
ALTER TABLE public.payroll_salary_slips
  ADD COLUMN IF NOT EXISTS salary_type TEXT NOT NULL DEFAULT 'fixed_monthly',
  ADD COLUMN IF NOT EXISTS rate_used NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hours_worked NUMERIC(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sessions_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS half_days NUMERIC(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS paid_leave_days NUMERIC(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS advance_deduction NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS whatsapp_delivery_status TEXT NOT NULL DEFAULT 'not_sent'
    CHECK (whatsapp_delivery_status IN ('not_sent', 'queued', 'sent', 'delivered', 'failed'));

-- 4. Extend billing_payments for Razorpay & refunds
ALTER TABLE public.billing_payments
  ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT,
  ADD COLUMN IF NOT EXISTS receipt_number TEXT,
  ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refund_status TEXT CHECK (refund_status IN ('partial', 'full')),
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_payments_rzp_id
  ON public.billing_payments (account_id, razorpay_payment_id)
  WHERE razorpay_payment_id IS NOT NULL;

-- 5. Org-isolated encrypted Razorpay & RazorpayX credentials
CREATE TABLE IF NOT EXISTS public.billing_razorpay_configs (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  is_active BOOLEAN NOT NULL DEFAULT false,
  key_id TEXT,
  encrypted_key_secret TEXT,
  encrypted_webhook_secret TEXT,
  razorpayx_enabled BOOLEAN NOT NULL DEFAULT false,
  razorpayx_account_number TEXT,
  razorpayx_key_id TEXT,
  encrypted_razorpayx_key_secret TEXT,
  encrypted_razorpayx_webhook_secret TEXT,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Billing Payment Links (Razorpay)
CREATE TABLE IF NOT EXISTS public.billing_payment_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.billing_invoices(id) ON DELETE CASCADE,
  external_link_id TEXT NOT NULL,
  short_url TEXT NOT NULL,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'partially_paid', 'paid', 'expired', 'cancelled')),
  whatsapp_sent_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, external_link_id)
);

CREATE INDEX IF NOT EXISTS idx_billing_payment_links_invoice
  ON public.billing_payment_links (account_id, invoice_id, created_at DESC);

-- 7. Isolated Salary Slip WhatsApp Deliveries (never enters shared inbox/AI)
CREATE TABLE IF NOT EXISTS public.payroll_whatsapp_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  slip_id UUID NOT NULL REFERENCES public.payroll_salary_slips(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.payroll_employees(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,
  template_name TEXT,
  provider_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sent', 'delivered', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 1,
  error_message TEXT,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_payroll_wa_deliveries_slip
  ON public.payroll_whatsapp_deliveries (account_id, slip_id, created_at DESC);

-- 8. RazorpayX Salary Payouts
CREATE TABLE IF NOT EXISTS public.payroll_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  slip_id UUID NOT NULL REFERENCES public.payroll_salary_slips(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.payroll_employees(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  payout_mode TEXT NOT NULL DEFAULT 'IMPS' CHECK (payout_mode IN ('IMPS', 'NEFT', 'RTGS', 'UPI')),
  beneficiary_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  external_payout_id TEXT,
  status TEXT NOT NULL DEFAULT 'processing'
    CHECK (status IN ('processing', 'processed', 'reversed', 'failed', 'cancelled')),
  failure_reason TEXT,
  confirmed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, idempotency_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_payouts_active_slip
  ON public.payroll_payouts (account_id, slip_id)
  WHERE status IN ('processing', 'processed');

-- 9. Auto-increment Employee ID helper
CREATE OR REPLACE FUNCTION public.next_billing_employee_code(p_account_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq INTEGER;
BEGIN
  INSERT INTO public.billing_settings (account_id)
  VALUES (p_account_id)
  ON CONFLICT (account_id) DO NOTHING;

  UPDATE public.billing_settings
  SET employee_next_seq = employee_next_seq + 1,
      updated_at = NOW()
  WHERE account_id = p_account_id
  RETURNING employee_next_seq - 1 INTO v_seq;

  RETURN 'EMP-' || LPAD(v_seq::TEXT, 4, '0');
END;
$$;

REVOKE ALL ON FUNCTION public.next_billing_employee_code(UUID) FROM PUBLIC, authenticated, anon;
GRANT EXECUTE ON FUNCTION public.next_billing_employee_code(UUID) TO service_role;

-- 10. Concurrency-safe, row-locked RazorpayX payout reservation RPC
CREATE OR REPLACE FUNCTION public.reserve_payroll_payout(
  p_account_id UUID,
  p_slip_id UUID,
  p_actor_user_id UUID,
  p_payout_mode TEXT,
  p_beneficiary_snapshot JSONB,
  p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_slip RECORD;
  v_existing RECORD;
  v_payout RECORD;
BEGIN
  SELECT id, employee_id, net_pay, status
  INTO v_slip
  FROM public.payroll_salary_slips
  WHERE id = p_slip_id AND account_id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Salary slip not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_slip.status IN ('draft', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot initiate payout for a % salary slip', v_slip.status USING ERRCODE = '22023';
  END IF;

  IF v_slip.status = 'paid' THEN
    RAISE EXCEPTION 'Salary slip is already marked paid' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
  FROM public.payroll_payouts
  WHERE account_id = p_account_id
    AND (idempotency_key = p_idempotency_key OR (slip_id = p_slip_id AND status IN ('processing', 'processed')))
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object('payout', to_jsonb(v_existing), 'deduplicated', true);
  END IF;

  INSERT INTO public.payroll_payouts (
    account_id, slip_id, employee_id, idempotency_key,
    amount, currency, payout_mode, beneficiary_snapshot,
    status, confirmed_by, confirmed_at
  )
  VALUES (
    p_account_id, p_slip_id, v_slip.employee_id, p_idempotency_key,
    v_slip.net_pay, 'INR', p_payout_mode, p_beneficiary_snapshot,
    'processing', p_actor_user_id, NOW()
  )
  RETURNING * INTO v_payout;

  RETURN jsonb_build_object('payout', to_jsonb(v_payout), 'deduplicated', false);
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_payroll_payout(UUID, UUID, UUID, TEXT, JSONB, TEXT) FROM PUBLIC, authenticated, anon;
GRANT EXECUTE ON FUNCTION public.reserve_payroll_payout(UUID, UUID, UUID, TEXT, JSONB, TEXT) TO service_role;

-- 11. Strict Server-Only RLS & Grants
ALTER TABLE public.billing_razorpay_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_payment_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_whatsapp_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_payouts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.billing_razorpay_configs,
  public.billing_payment_links,
  public.payroll_whatsapp_deliveries,
  public.payroll_payouts FROM PUBLIC, authenticated, anon;

GRANT ALL ON public.billing_razorpay_configs,
  public.billing_payment_links,
  public.payroll_whatsapp_deliveries,
  public.payroll_payouts TO service_role;

COMMIT;
