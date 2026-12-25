import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingSettings, BrandingSnapshot } from "./types";

/**
 * Resolves organization branding dynamically from `accounts` and
 * `billing_settings`. Never hardcodes any organization name or logo.
 */
export async function resolveOrgBranding(
  adminDb: SupabaseClient,
  accountId: string,
): Promise<{
  accountName: string;
  defaultCurrency: string;
  timezone: string;
  employeeNextSeq: number;
  settings: BillingSettings;
  snapshot: BrandingSnapshot;
}> {
  const [accountRes, settingsRes] = await Promise.all([
    adminDb
      .from("accounts")
      .select("id, name, default_currency")
      .eq("id", accountId)
      .maybeSingle(),
    adminDb
      .from("billing_settings")
      .select("*")
      .eq("account_id", accountId)
      .maybeSingle(),
  ]);

  const accountName = accountRes.data?.name || "Organization";
  const defaultCurrency = accountRes.data?.default_currency || "INR";
  const timezone = "Asia/Kolkata";

  const raw = settingsRes.data as
    | (Partial<BillingSettings> & { employee_next_seq?: number | null })
    | null;
  const settings: BillingSettings = {
    account_id: accountId,
    use_crm_branding: raw?.use_crm_branding ?? true,
    business_name: raw?.business_name ?? null,
    logo_url: raw?.logo_url ?? null,
    address: raw?.address ?? null,
    phone: raw?.phone ?? null,
    email: raw?.email ?? null,
    website: raw?.website ?? null,
    gstin: raw?.gstin ?? null,
    pan: raw?.pan ?? null,
    invoice_prefix: raw?.invoice_prefix || "INV-",
    invoice_next_seq: raw?.invoice_next_seq ?? 1001,
    salary_slip_prefix: raw?.salary_slip_prefix || "SAL-",
    salary_slip_next_seq: raw?.salary_slip_next_seq ?? 1001,
    default_currency: raw?.default_currency || defaultCurrency,
    default_payment_terms: raw?.default_payment_terms || "Due on receipt",
    bank_details: raw?.bank_details ?? {},
    upi_id: raw?.upi_id ?? null,
    authorized_signature_url: raw?.authorized_signature_url ?? null,
    company_stamp_url: raw?.company_stamp_url ?? null,
    footer_message: raw?.footer_message ?? null,
    accent_color: raw?.accent_color || "#f97316",
    template_style: raw?.template_style || "modern",
    gst_enabled: raw?.gst_enabled ?? false,
    auto_send_salary_slip_whatsapp: raw?.auto_send_salary_slip_whatsapp ?? false,
    salary_slip_template_name: raw?.salary_slip_template_name ?? null,
    monthly_proration_policy: raw?.monthly_proration_policy || "calendar_days",
    payroll_cycle_type: raw?.payroll_cycle_type ?? "monthly",
    payroll_cycle_anchor_date: raw?.payroll_cycle_anchor_date ?? null,
    payroll_payment_day_offset: raw?.payroll_payment_day_offset ?? 0,
  };

  const displayName =
    !settings.use_crm_branding && settings.business_name?.trim()
      ? settings.business_name.trim()
      : accountName;

  const snapshot: BrandingSnapshot = {
    business_name: displayName,
    logo_url: settings.logo_url,
    address: settings.address ?? "",
    phone: settings.phone ?? "",
    email: settings.email ?? "",
    website: settings.website ?? "",
    gstin: settings.gstin ?? "",
    pan: settings.pan ?? "",
    bank_details: settings.bank_details ?? {},
    upi_id: settings.upi_id ?? "",
    authorized_signature_url: settings.authorized_signature_url,
    company_stamp_url: settings.company_stamp_url,
    footer_message: settings.footer_message ?? "",
    accent_color: settings.accent_color || "#f97316",
    template_style: settings.template_style || "modern",
  };

  return {
    accountName,
    defaultCurrency: settings.default_currency || defaultCurrency,
    timezone,
    employeeNextSeq: raw?.employee_next_seq ?? 101,
    settings,
    snapshot,
  };
}
