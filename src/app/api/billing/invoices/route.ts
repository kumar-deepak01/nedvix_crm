import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  calculateInvoiceTotals,
  computeInvoiceStatus,
} from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const invoiceItemSchema = z.object({
  item_id: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(500).nullable().optional(),
  hsn_sac: z.string().max(32).nullable().optional(),
  quantity: z.number().positive().max(1_000_000),
  unit_price: z.number().min(0).max(1_000_000_000),
  discount_amount: z.number().min(0).max(1_000_000_000).optional().default(0),
  tax_rate: z.number().min(0).max(100).optional().default(0),
});

const createInvoiceSchema = z.object({
  idempotency_key: z.string().max(120).optional(),
  contact_id: z.string().uuid().nullable().optional(),
  customer_name: z.string().trim().min(1).max(160),
  customer_phone: z.string().max(40).nullable().optional(),
  customer_email: z.string().max(160).nullable().optional(),
  customer_address: z.string().max(500).nullable().optional(),
  customer_gstin: z.string().max(32).nullable().optional(),
  title: z.string().max(100).optional().default("Tax Invoice"),
  reference_number: z.string().max(80).nullable().optional(),
  payment_terms: z.string().max(120).nullable().optional(),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currency: z.string().length(3).optional().default("INR"),
  mode: z.enum(["draft", "issue"]).default("issue"),
  discount_type: z.enum(["fixed", "percent"]).optional().default("fixed"),
  discount_value: z.number().min(0).optional().default(0),
  gst_mode: z.enum(["none", "cgst_sgst", "igst"]).optional().default("none"),
  apply_round_off: z.boolean().optional().default(false),
  payment_instructions: z.string().max(500).nullable().optional(),
  bank_details: z.record(z.string(), z.unknown()).optional(),
  upi_id: z.string().max(120).nullable().optional(),
  include_upi_qr: z.boolean().optional().default(false),
  notes: z.string().max(1000).nullable().optional(),
  terms_and_conditions: z.string().max(1500).nullable().optional(),
  branding_override: z.record(z.string(), z.unknown()).optional(),
  items: z.array(invoiceItemSchema).min(1).max(200),
});

export async function GET(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search")?.trim() || "";
    const status = searchParams.get("status")?.trim() || "";
    const month = searchParams.get("month")?.trim() || "";
    const from = searchParams.get("from")?.trim() || "";
    const to = searchParams.get("to")?.trim() || "";
    const page = Math.max(1, Number(searchParams.get("page") || "1"));
    const pageSize = Math.min(100, Math.max(1, Number(searchParams.get("pageSize") || "25")));
    const sortBy = searchParams.get("sortBy") === "grand_total" ? "grand_total" : "issue_date";
    const sortDir = searchParams.get("sortDir") === "asc";

    let query = adminDb
      .from("billing_invoices")
      .select("*, items:billing_invoice_items(*)", { count: "exact" })
      .eq("account_id", ctx.accountId);

    if (search) {
      const safe = search.replace(/[%_]/g, "");
      query = query.or(
        `customer_name.ilike.%${safe}%,customer_phone.ilike.%${safe}%,invoice_number.ilike.%${safe}%`,
      );
    }
    if (status && status !== "all") {
      query = query.eq("status", status);
    }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      const start = `${month}-01`;
      const [y, m] = month.split("-").map(Number);
      const endDate = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      query = query.gte("issue_date", start).lte("issue_date", endDate);
    }
    if (from) query = query.gte("issue_date", from);
    if (to) query = query.lte("issue_date", to);

    const { data, error, count } = await query
      .order(sortBy, { ascending: sortDir })
      .order("created_at", { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      invoices: data ?? [],
      total: count ?? 0,
      page,
      pageSize,
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.create");
    const body = await request.json().catch(() => null);
    const parsed = createInvoiceSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid invoice payload" },
        { status: 400 },
      );
    }

    const input = parsed.data;

    const [contactRes, existingRes] = await Promise.all([
      input.contact_id
        ? adminDb
            .from("contacts")
            .select("id")
            .eq("id", input.contact_id)
            .eq("account_id", ctx.accountId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      input.idempotency_key
        ? adminDb
            .from("billing_invoices")
            .select("*, items:billing_invoice_items(*)")
            .eq("account_id", ctx.accountId)
            .eq("idempotency_key", input.idempotency_key)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    if (input.contact_id && !contactRes.data) {
      return NextResponse.json(
        { error: "Contact not found in this organization" },
        { status: 404 },
      );
    }

    if (existingRes.data) {
      return NextResponse.json({ invoice: existingRes.data, deduplicated: true });
    }

    // Server-side recalculation (never trust client totals)
    const totals = calculateInvoiceTotals({
      items: input.items,
      discount_type: input.discount_type,
      discount_value: input.discount_value,
      gst_mode: input.gst_mode,
      apply_round_off: input.apply_round_off,
    });

    const org = await resolveOrgBranding(adminDb, ctx.accountId);

    const { data: invoiceNumber, error: numErr } = await adminDb.rpc(
      "next_billing_document_number",
      { p_account_id: ctx.accountId, p_doc_type: "invoice" },
    );
    if (numErr || !invoiceNumber) {
      return NextResponse.json(
        { error: "Failed to allocate invoice number" },
        { status: 500 },
      );
    }

    const brandingSnapshot = {
      ...org.snapshot,
      ...(input.branding_override ?? {}),
    };

    const initialStatus =
      input.mode === "draft"
        ? "draft"
        : computeInvoiceStatus({
            currentStatus: "pending",
            grandTotal: totals.grand_total,
            amountPaid: 0,
            dueDate: input.due_date,
          });

    const nowIso = new Date().toISOString();
    const { data: invoice, error: invErr } = await adminDb
      .from("billing_invoices")
      .insert({
        account_id: ctx.accountId,
        invoice_number: String(invoiceNumber),
        idempotency_key: input.idempotency_key ?? null,
        contact_id: input.contact_id ?? null,
        customer_name: input.customer_name,
        customer_phone: input.customer_phone ?? null,
        customer_email: input.customer_email ?? null,
        customer_address: input.customer_address ?? null,
        customer_gstin: input.customer_gstin ?? null,
        title: input.title,
        reference_number: input.reference_number ?? null,
        payment_terms: input.payment_terms ?? null,
        issue_date: input.issue_date,
        due_date: input.due_date,
        currency: input.currency.toUpperCase(),
        status: initialStatus,
        discount_type: input.discount_type,
        discount_value: input.discount_value,
        gst_mode: input.gst_mode,
        subtotal: totals.subtotal,
        discount_amount: totals.discount_amount,
        tax_amount: totals.tax_amount,
        cgst_amount: totals.cgst_amount,
        sgst_amount: totals.sgst_amount,
        igst_amount: totals.igst_amount,
        round_off: totals.round_off,
        grand_total: totals.grand_total,
        amount_paid: 0,
        balance_due: totals.grand_total,
        payment_instructions: input.payment_instructions ?? null,
        bank_details: input.bank_details ?? org.snapshot.bank_details ?? {},
        upi_id: input.upi_id ?? org.snapshot.upi_id ?? null,
        include_upi_qr: input.include_upi_qr,
        notes: input.notes ?? null,
        terms_and_conditions: input.terms_and_conditions ?? null,
        branding_snapshot: brandingSnapshot,
        issued_at: input.mode === "issue" ? nowIso : null,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      })
      .select("*")
      .single();

    if (invErr || !invoice) {
      return NextResponse.json(
        { error: invErr?.message || "Failed to save invoice" },
        { status: 500 },
      );
    }

    const itemRows = totals.items.map((item, idx) => ({
      account_id: ctx.accountId,
      invoice_id: invoice.id,
      sort_order: idx,
      item_id: item.item_id ?? null,
      name: item.name,
      description: item.description ?? null,
      hsn_sac: item.hsn_sac ?? null,
      quantity: item.quantity,
      unit_price: item.unit_price,
      discount_amount: item.discount_amount ?? 0,
      tax_rate: item.tax_rate ?? 0,
      line_total: item.line_total,
    }));

    const { data: insertedItems } = await adminDb
      .from("billing_invoice_items")
      .insert(itemRows)
      .select("*");

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "invoice",
      entity_id: invoice.id,
      action: input.mode === "draft" ? "invoice.draft_created" : "invoice.issued",
      actor_user_id: ctx.userId,
      details: {
        invoice_number: invoice.invoice_number,
        grand_total: invoice.grand_total,
      },
    });

    return NextResponse.json(
      { invoice: { ...invoice, items: insertedItems ?? [] } },
      { status: 201 },
    );
  } catch (err) {
    return billingErrorResponse(err);
  }
}
