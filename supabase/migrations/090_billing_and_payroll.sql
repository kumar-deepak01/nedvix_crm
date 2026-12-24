-- ============================================================
-- 090_billing_and_payroll.sql
--
-- Additive, multi-tenant Billing & Payroll module for NEDVIXCRM:
--   - Organization billing/payroll settings & branding
--   - Saved invoice items/services catalog
--   - Invoices, line items, and auditable payment history
--   - Payroll employees, salary components, salary slips & items
--   - Granular per-user billing/payroll permissions & audit logs
--   - Concurrency-safe document numbering RPC
-- ============================================================

BEGIN;

-- 1. Organization Billing & Branding Settings
CREATE TABLE IF NOT EXISTS public.billing_settings (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  use_crm_branding BOOLEAN NOT NULL DEFAULT true,
  business_name TEXT,
  logo_url TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  website TEXT,
  gstin TEXT,
  pan TEXT,
  invoice_prefix TEXT NOT NULL DEFAULT 'INV-',
  invoice_next_seq INTEGER NOT NULL DEFAULT 1001 CHECK (invoice_next_seq >= 1),
  salary_slip_prefix TEXT NOT NULL DEFAULT 'SAL-',
  salary_slip_next_seq INTEGER NOT NULL DEFAULT 1001 CHECK (salary_slip_next_seq >= 1),
  default_currency TEXT NOT NULL DEFAULT 'INR',
  default_payment_terms TEXT NOT NULL DEFAULT 'Due on receipt',
  bank_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  upi_id TEXT,
  authorized_signature_url TEXT,
  company_stamp_url TEXT,
  footer_message TEXT,
  accent_color TEXT NOT NULL DEFAULT '#f97316',
  template_style TEXT NOT NULL DEFAULT 'modern'
    CHECK (template_style IN ('modern', 'classic', 'minimal')),
  gst_enabled BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Saved Invoice Items & Services
CREATE TABLE IF NOT EXISTS public.billing_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  hsn_sac TEXT,
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_items_account_active
  ON public.billing_items (account_id, is_active, name);

-- 3. Invoices
CREATE TABLE IF NOT EXISTS public.billing_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  idempotency_key TEXT,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  customer_email TEXT,
  customer_address TEXT,
  customer_gstin TEXT,
  title TEXT NOT NULL DEFAULT 'Tax Invoice',
  reference_number TEXT,
  payment_terms TEXT,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE NOT NULL DEFAULT CURRENT_DATE,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending', 'partially_paid', 'paid', 'overdue', 'cancelled')),
  discount_type TEXT NOT NULL DEFAULT 'fixed' CHECK (discount_type IN ('fixed', 'percent')),
  discount_value NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  gst_mode TEXT NOT NULL DEFAULT 'none' CHECK (gst_mode IN ('none', 'cgst_sgst', 'igst')),
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  cgst_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  sgst_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  igst_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  round_off NUMERIC(10,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  amount_paid NUMERIC(14,2) NOT NULL DEFAULT 0,
  balance_due NUMERIC(14,2) NOT NULL DEFAULT 0,
  payment_instructions TEXT,
  bank_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  upi_id TEXT,
  include_upi_qr BOOLEAN NOT NULL DEFAULT false,
  notes TEXT,
  terms_and_conditions TEXT,
  branding_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  issued_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, invoice_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_invoices_idempotency
  ON public.billing_invoices (account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_billing_invoices_account_status_date
  ON public.billing_invoices (account_id, status, issue_date DESC);

-- 4. Invoice Line Items
CREATE TABLE IF NOT EXISTS public.billing_invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.billing_invoices(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  item_id UUID REFERENCES public.billing_items(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  hsn_sac TEXT,
  quantity NUMERIC(12,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  line_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_invoice_items_invoice
  ON public.billing_invoice_items (invoice_id, sort_order);

-- 5. Invoice Payments
CREATE TABLE IF NOT EXISTS public.billing_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.billing_invoices(id) ON DELETE CASCADE,
  idempotency_key TEXT,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  payment_method TEXT NOT NULL DEFAULT 'upi'
    CHECK (payment_method IN ('cash', 'upi', 'bank_transfer', 'card', 'cheque', 'other')),
  reference TEXT,
  notes TEXT,
  is_reversal BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_payments_idempotency
  ON public.billing_payments (account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_billing_payments_invoice
  ON public.billing_payments (account_id, invoice_id, payment_date DESC);

-- 6. Payroll Employees (independent of paid CRM seats)
CREATE TABLE IF NOT EXISTS public.payroll_employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  linked_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  employee_code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  photo_url TEXT,
  designation TEXT,
  department TEXT,
  phone TEXT,
  email TEXT,
  joining_date DATE,
  employment_type TEXT NOT NULL DEFAULT 'full_time'
    CHECK (employment_type IN ('full_time', 'part_time', 'intern', 'contract', 'freelancer')),
  basic_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (basic_salary >= 0),
  default_earnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  default_deductions JSONB NOT NULL DEFAULT '[]'::jsonb,
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer'
    CHECK (payment_method IN ('bank_transfer', 'upi', 'cash', 'cheque', 'other')),
  bank_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  pan TEXT,
  uan TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, employee_code)
);

CREATE INDEX IF NOT EXISTS idx_payroll_employees_account_status
  ON public.payroll_employees (account_id, status, full_name);

-- 7. Reusable Salary Component Templates
CREATE TABLE IF NOT EXISTS public.payroll_salary_components (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  component_type TEXT NOT NULL CHECK (component_type IN ('earning', 'deduction')),
  default_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (default_amount >= 0),
  is_recurring BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Salary Slips
CREATE TABLE IF NOT EXISTS public.payroll_salary_slips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.payroll_employees(id) ON DELETE RESTRICT,
  slip_number TEXT NOT NULL,
  idempotency_key TEXT,
  pay_month INTEGER NOT NULL CHECK (pay_month BETWEEN 1 AND 12),
  pay_year INTEGER NOT NULL CHECK (pay_year BETWEEN 2000 AND 2100),
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  working_days NUMERIC(5,2) NOT NULL DEFAULT 30 CHECK (working_days >= 0),
  paid_days NUMERIC(5,2) NOT NULL DEFAULT 30 CHECK (paid_days >= 0),
  lwp_days NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (lwp_days >= 0),
  overtime_hours NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (overtime_hours >= 0),
  gross_earnings NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_deductions NUMERIC(14,2) NOT NULL DEFAULT 0,
  net_pay NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'issued', 'paid', 'cancelled')),
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer',
  payment_date DATE,
  payment_reference TEXT,
  notes TEXT,
  employee_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  branding_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  issued_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, slip_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_slips_unique_active_period
  ON public.payroll_salary_slips (account_id, employee_id, pay_month, pay_year)
  WHERE status IN ('issued', 'paid');

CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_slips_idempotency
  ON public.payroll_salary_slips (account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payroll_slips_account_period
  ON public.payroll_salary_slips (account_id, pay_year DESC, pay_month DESC, status);

-- 9. Salary Slip Line Items
CREATE TABLE IF NOT EXISTS public.payroll_salary_slip_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  slip_id UUID NOT NULL REFERENCES public.payroll_salary_slips(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  component_type TEXT NOT NULL CHECK (component_type IN ('earning', 'deduction')),
  label TEXT NOT NULL,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  is_recurring BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payroll_slip_items_slip
  ON public.payroll_salary_slip_items (slip_id, sort_order);

-- 10. Granular Billing & Payroll Permissions (per user within account)
CREATE TABLE IF NOT EXISTS public.billing_permissions (
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, user_id)
);

-- 11. Audit Logs for Billing & Payroll actions
CREATE TABLE IF NOT EXISTS public.billing_document_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  domain TEXT NOT NULL CHECK (domain IN ('billing', 'payroll')),
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  action TEXT NOT NULL,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_audit_account_created
  ON public.billing_document_audit_logs (account_id, created_at DESC);

-- 12. Concurrency-safe, transaction-locked document numbering RPC
CREATE OR REPLACE FUNCTION public.next_billing_document_number(
  p_account_id UUID,
  p_doc_type TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prefix TEXT;
  v_seq INTEGER;
BEGIN
  INSERT INTO public.billing_settings (account_id)
  VALUES (p_account_id)
  ON CONFLICT (account_id) DO NOTHING;

  IF p_doc_type = 'invoice' THEN
    UPDATE public.billing_settings
    SET invoice_next_seq = invoice_next_seq + 1,
        updated_at = NOW()
    WHERE account_id = p_account_id
    RETURNING invoice_prefix, invoice_next_seq - 1 INTO v_prefix, v_seq;
  ELSIF p_doc_type = 'salary_slip' THEN
    UPDATE public.billing_settings
    SET salary_slip_next_seq = salary_slip_next_seq + 1,
        updated_at = NOW()
    WHERE account_id = p_account_id
    RETURNING salary_slip_prefix, salary_slip_next_seq - 1 INTO v_prefix, v_seq;
  ELSE
    RAISE EXCEPTION 'Unsupported document type: %', p_doc_type USING ERRCODE = '22023';
  END IF;

  RETURN COALESCE(v_prefix, '') || LPAD(v_seq::TEXT, 4, '0');
END;
$$;

REVOKE ALL ON FUNCTION public.next_billing_document_number(UUID, TEXT) FROM PUBLIC, authenticated, anon;
GRANT EXECUTE ON FUNCTION public.next_billing_document_number(UUID, TEXT) TO service_role;

-- 12b. Concurrency-safe, row-locked payment recording RPC
CREATE OR REPLACE FUNCTION public.record_billing_invoice_payment(
  p_account_id UUID,
  p_invoice_id UUID,
  p_actor_user_id UUID,
  p_amount NUMERIC(14,2),
  p_payment_date DATE,
  p_payment_method TEXT,
  p_reference TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv RECORD;
  v_dup RECORD;
  v_payment RECORD;
  v_total_paid NUMERIC(14,2);
  v_balance_due NUMERIC(14,2);
  v_next_status TEXT;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be positive' USING ERRCODE = '22023';
  END IF;

  SELECT id, status, grand_total, amount_paid, balance_due, due_date
  INTO v_inv
  FROM public.billing_invoices
  WHERE id = p_invoice_id AND account_id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    SELECT * INTO v_dup
    FROM public.billing_payments
    WHERE account_id = p_account_id AND idempotency_key = p_idempotency_key
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'payment', to_jsonb(v_dup),
        'invoice', jsonb_build_object(
          'id', v_inv.id,
          'status', v_inv.status,
          'amount_paid', v_inv.amount_paid,
          'balance_due', v_inv.balance_due
        ),
        'deduplicated', true
      );
    END IF;
  END IF;

  IF v_inv.status IN ('draft', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot record payment for a % invoice', v_inv.status USING ERRCODE = '22023';
  END IF;

  IF p_amount > COALESCE(v_inv.balance_due, 0) + 0.01 THEN
    RAISE EXCEPTION 'Payment amount (%) exceeds remaining balance (%)', p_amount, v_inv.balance_due USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.billing_payments (
    account_id,
    invoice_id,
    idempotency_key,
    amount,
    payment_date,
    payment_method,
    reference,
    notes,
    created_by
  )
  VALUES (
    p_account_id,
    p_invoice_id,
    NULLIF(trim(p_idempotency_key), ''),
    p_amount,
    p_payment_date,
    p_payment_method,
    p_reference,
    p_notes,
    p_actor_user_id
  )
  RETURNING * INTO v_payment;

  SELECT COALESCE(SUM(CASE WHEN is_reversal THEN -amount ELSE amount END), 0)
  INTO v_total_paid
  FROM public.billing_payments
  WHERE account_id = p_account_id AND invoice_id = p_invoice_id;

  v_balance_due := GREATEST(0, ROUND(v_inv.grand_total - v_total_paid, 2));

  IF v_balance_due <= 0 AND v_inv.grand_total > 0 THEN
    v_next_status := 'paid';
  ELSIF v_total_paid > 0 AND v_balance_due > 0 THEN
    v_next_status := 'partially_paid';
  ELSIF v_inv.due_date < CURRENT_DATE THEN
    v_next_status := 'overdue';
  ELSE
    v_next_status := 'pending';
  END IF;

  UPDATE public.billing_invoices
  SET amount_paid = v_total_paid,
      balance_due = v_balance_due,
      status = v_next_status,
      updated_by = p_actor_user_id,
      updated_at = NOW()
  WHERE id = p_invoice_id AND account_id = p_account_id;

  INSERT INTO public.billing_document_audit_logs (
    account_id, domain, entity_type, entity_id, action, actor_user_id, details
  )
  VALUES (
    p_account_id,
    'billing',
    'payment',
    v_payment.id,
    'payment.recorded',
    p_actor_user_id,
    jsonb_build_object(
      'invoice_id', p_invoice_id,
      'amount', p_amount,
      'method', p_payment_method,
      'new_status', v_next_status
    )
  );

  RETURN jsonb_build_object(
    'payment', to_jsonb(v_payment),
    'invoice', jsonb_build_object(
      'id', p_invoice_id,
      'status', v_next_status,
      'amount_paid', v_total_paid,
      'balance_due', v_balance_due
    ),
    'deduplicated', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_billing_invoice_payment(UUID, UUID, UUID, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, authenticated, anon;
GRANT EXECUTE ON FUNCTION public.record_billing_invoice_payment(UUID, UUID, UUID, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 13. Strict Server-Only RLS & Grants (no direct browser PostgREST access)
ALTER TABLE public.billing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_salary_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_salary_slips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_salary_slip_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_document_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.billing_settings,
  public.billing_items,
  public.billing_invoices,
  public.billing_invoice_items,
  public.billing_payments,
  public.payroll_employees,
  public.payroll_salary_components,
  public.payroll_salary_slips,
  public.payroll_salary_slip_items,
  public.billing_permissions,
  public.billing_document_audit_logs FROM PUBLIC, authenticated, anon;

GRANT ALL ON public.billing_settings,
  public.billing_items,
  public.billing_invoices,
  public.billing_invoice_items,
  public.billing_payments,
  public.payroll_employees,
  public.payroll_salary_components,
  public.payroll_salary_slips,
  public.payroll_salary_slip_items,
  public.billing_permissions,
  public.billing_document_audit_logs TO service_role;

-- 14. Private storage bucket for billing logos / signatures / stamps
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'billing-assets',
  'billing-assets',
  false,
  2097152,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

COMMIT;
