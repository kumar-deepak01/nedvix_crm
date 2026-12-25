export const BILLING_PERMISSION_KEYS = [
  "attendance.manage",
  "billing.view",
  "billing.create",
  "billing.edit",
  "billing.record_payment",
  "billing.export",
  "billing.manage_settings",
  "payroll.view",
  "payroll.manage",
  "payroll.generate",
  "payroll.export",
  "payroll.share",
] as const;

export type BillingPermission = (typeof BILLING_PERMISSION_KEYS)[number];

export type InvoiceStatus =
  | "draft"
  | "pending"
  | "partially_paid"
  | "paid"
  | "overdue"
  | "cancelled";

export type SalarySlipStatus = "draft" | "issued" | "paid" | "cancelled";

export type PayrollWhatsAppDeliveryStatus =
  | "not_sent"
  | "queued"
  | "submitted"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "unconfirmed";

export interface PayrollWhatsAppDeliveryRecord {
  id: string;
  slip_id: string;
  recipient_phone: string;
  template_name: string | null;
  provider_message_id: string | null;
  status: Exclude<PayrollWhatsAppDeliveryStatus, "not_sent">;
  attempt_count: number;
  error_code: string | null;
  error_message: string | null;
  submitted_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  created_at: string;
}

export interface ApprovedDocumentTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  body_text: string;
  footer_text: string | null;
}

export type DocumentTemplateStyle = "modern" | "classic" | "minimal";

export type GstMode = "none" | "cgst_sgst" | "igst";

export type PaymentMethod =
  | "cash"
  | "upi"
  | "bank_transfer"
  | "card"
  | "cheque"
  | "other";

export type EmploymentType =
  | "full_time"
  | "part_time"
  | "intern"
  | "contract"
  | "freelancer";

export type SalaryType =
  | "fixed_monthly"
  | "daily"
  | "hourly"
  | "per_session"
  | "internship_stipend"
  | "commission"
  | "fixed_plus_commission"
  | "custom";

export type MonthlyProrationPolicy =
  | "calendar_days"
  | "fixed_30"
  | "working_days";

export interface BankDetails {
  account_holder?: string;
  bank_name?: string;
  account_number?: string;
  ifsc_code?: string;
  branch?: string;
}

export interface BrandingSnapshot {
  business_name: string;
  logo_url: string | null;
  address: string;
  phone: string;
  email: string;
  website: string;
  gstin: string;
  pan: string;
  bank_details: BankDetails;
  upi_id: string;
  authorized_signature_url: string | null;
  company_stamp_url: string | null;
  footer_message: string;
  accent_color: string;
  template_style: DocumentTemplateStyle;
}

export type PayrollCycleType =
  | "monthly"
  | "weekly"
  | "biweekly_15"
  | "every_10_days"
  | "flexible";

export interface BillingSettings {
  account_id: string;
  use_crm_branding: boolean;
  business_name: string | null;
  logo_url: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  gstin: string | null;
  pan: string | null;
  invoice_prefix: string;
  invoice_next_seq: number;
  salary_slip_prefix: string;
  salary_slip_next_seq: number;
  default_currency: string;
  default_payment_terms: string;
  bank_details: BankDetails;
  upi_id: string | null;
  authorized_signature_url: string | null;
  company_stamp_url: string | null;
  footer_message: string | null;
  accent_color: string;
  template_style: DocumentTemplateStyle;
  gst_enabled: boolean;
  auto_send_salary_slip_whatsapp?: boolean;
  salary_slip_template_name?: string | null;
  monthly_proration_policy?: MonthlyProrationPolicy;
  payroll_cycle_type?: PayrollCycleType;
  payroll_cycle_anchor_date?: string | null;
  payroll_payment_day_offset?: number;
}

export interface BillingItem {
  id: string;
  account_id: string;
  name: string;
  description: string | null;
  hsn_sac: string | null;
  unit_price: number;
  tax_rate: number;
  is_active: boolean;
}

export interface BillingInvoiceItemInput {
  item_id?: string | null;
  name: string;
  description?: string | null;
  hsn_sac?: string | null;
  quantity: number;
  unit_price: number;
  discount_amount?: number;
  tax_rate?: number;
}

export interface BillingInvoice {
  id: string;
  account_id: string;
  invoice_number: string;
  contact_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  customer_email: string | null;
  customer_address: string | null;
  customer_gstin: string | null;
  title: string;
  reference_number: string | null;
  payment_terms: string | null;
  issue_date: string;
  due_date: string;
  currency: string;
  status: InvoiceStatus;
  discount_type: "fixed" | "percent";
  discount_value: number;
  gst_mode: GstMode;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  round_off: number;
  grand_total: number;
  amount_paid: number;
  balance_due: number;
  payment_instructions: string | null;
  bank_details: BankDetails;
  upi_id: string | null;
  include_upi_qr: boolean;
  notes: string | null;
  terms_and_conditions: string | null;
  branding_snapshot: Partial<BrandingSnapshot>;
  issued_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  created_at: string;
  updated_at: string;
  items?: Array<BillingInvoiceItemInput & { id?: string; line_total: number }>;
  payments?: BillingPayment[];
}

export interface BillingPayment {
  id: string;
  account_id: string;
  invoice_id: string;
  amount: number;
  payment_date: string;
  payment_method: PaymentMethod;
  reference: string | null;
  notes: string | null;
  is_reversal: boolean;
  razorpay_payment_id?: string | null;
  razorpay_order_id?: string | null;
  receipt_number?: string | null;
  refund_amount?: number;
  refund_status?: "partial" | "full" | null;
  refunded_at?: string | null;
  created_at: string;
}

export interface SalaryComponentItem {
  label: string;
  amount: number;
  is_recurring?: boolean;
}

export interface PayrollEmployee {
  id: string;
  account_id: string;
  linked_user_id: string | null;
  employee_code: string;
  full_name: string;
  photo_url: string | null;
  designation: string | null;
  department: string | null;
  phone: string | null;
  email: string | null;
  joining_date: string | null;
  employment_type: EmploymentType;
  salary_type?: SalaryType;
  salary_rate?: number;
  commission_rate?: number;
  basic_salary: number;
  default_earnings: SalaryComponentItem[];
  default_deductions: SalaryComponentItem[];
  payment_method: PaymentMethod;
  upi_id?: string | null;
  whatsapp_country_code?: string;
  whatsapp_number?: string | null;
  whatsapp_consent?: boolean;
  whatsapp_verified?: boolean;
  bank_details?: BankDetails;
  bank_account_masked?: string | null;
  pan?: string | null;
  uan?: string | null;
  status: "active" | "inactive";
  created_at: string;
  updated_at: string;
}

export interface PayrollSalarySlip {
  id: string;
  account_id: string;
  employee_id: string;
  slip_number: string;
  pay_month: number;
  pay_year: number;
  issue_date: string;
  period_start?: string | null;
  period_end?: string | null;
  working_days: number;
  paid_days: number;
  lwp_days: number;
  overtime_hours: number;
  gross_earnings: number;
  total_deductions: number;
  net_pay: number;
  status: SalarySlipStatus;
  payment_method: string;
  payment_date: string | null;
  payment_reference: string | null;
  notes: string | null;
  employee_snapshot: Record<string, unknown>;
  branding_snapshot: Partial<BrandingSnapshot>;
  issued_at: string | null;
  paid_at: string | null;
  cancelled_at: string | null;
  salary_type?: SalaryType;
  rate_used?: number;
  hours_worked?: number;
  sessions_count?: number;
  half_days?: number;
  paid_leave_days?: number;
  commission_amount?: number;
  overtime_amount?: number;
  advance_deduction?: number;
  whatsapp_delivery_status?: PayrollWhatsAppDeliveryStatus;
  latest_delivery?: PayrollWhatsAppDeliveryRecord | null;
  created_at: string;
  updated_at: string;
  items?: Array<{
    id?: string;
    component_type: "earning" | "deduction";
    label: string;
    amount: number;
    is_recurring: boolean;
  }>;
}
