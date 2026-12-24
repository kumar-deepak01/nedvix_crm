"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Copy,
  Download,
  Plus,
  Printer,
  Send,
  Trash2,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { calculateInvoiceTotals, formatMoney } from "@/lib/billing/calculations";
import type {
  BillingInvoice,
  BillingInvoiceItemInput,
  BillingItem,
  BillingPayment,
  BillingSettings,
  BrandingSnapshot,
  GstMode,
} from "@/lib/billing/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { InvoiceA4Preview } from "./document-preview";

interface ContactOption {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
}

export function InvoiceEditorModal({
  open,
  onOpenChange,
  branding,
  settings,
  initialInvoice,
  savedItems,
  onSaved,
  onOpenPayment,
  onOpenShare,
  onDuplicate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branding: BrandingSnapshot;
  settings: BillingSettings;
  initialInvoice?: BillingInvoice | null;
  savedItems: BillingItem[];
  onSaved: (invoice: BillingInvoice) => void;
  onOpenPayment?: (inv: BillingInvoice) => void;
  onOpenShare?: (inv: BillingInvoice) => void;
  onDuplicate?: (inv: BillingInvoice) => void;
}) {
  const isEditingDraft = Boolean(initialInvoice?.id && initialInvoice.status === "draft");
  const isViewingExisting = Boolean(initialInvoice?.id && initialInvoice.status !== "draft");
  const draftKey = `nedvix:billing:invoice_draft_v1:${settings.account_id}`;
  const today = new Date().toISOString().slice(0, 10);

  const [mobileTab, setMobileTab] = useState<"editor" | "preview">("editor");
  const [contacts, setContacts] = useState<ContactOption[]>([]);
  const [contactSearch, setContactSearch] = useState("");
  const [contactId, setContactId] = useState<string | null>(
    initialInvoice?.contact_id ?? null,
  );
  const [customerName, setCustomerName] = useState(
    initialInvoice?.customer_name ?? "",
  );
  const [customerPhone, setCustomerPhone] = useState(
    initialInvoice?.customer_phone ?? "",
  );
  const [customerEmail, setCustomerEmail] = useState(
    initialInvoice?.customer_email ?? "",
  );
  const [customerAddress, setCustomerAddress] = useState(
    initialInvoice?.customer_address ?? "",
  );
  const [customerGstin, setCustomerGstin] = useState(
    initialInvoice?.customer_gstin ?? "",
  );
  const [title, setTitle] = useState(initialInvoice?.title ?? "Tax Invoice");
  const [referenceNumber, setReferenceNumber] = useState(
    initialInvoice?.reference_number ?? "",
  );
  const [issueDate, setIssueDate] = useState(
    initialInvoice?.issue_date ?? today,
  );
  const [dueDate, setDueDate] = useState(initialInvoice?.due_date ?? today);
  const [currency, setCurrency] = useState(
    initialInvoice?.currency ?? settings.default_currency ?? "INR",
  );
  const [discountType, setDiscountType] = useState<"fixed" | "percent">(
    initialInvoice?.discount_type ?? "fixed",
  );
  const [discountValue, setDiscountValue] = useState(
    String(initialInvoice?.discount_value ?? 0),
  );
  const [gstMode, setGstMode] = useState<GstMode>(
    initialInvoice?.gst_mode ?? (settings.gst_enabled ? "cgst_sgst" : "none"),
  );
  const [notes, setNotes] = useState(initialInvoice?.notes ?? "");
  const [terms, setTerms] = useState(
    initialInvoice?.terms_and_conditions ?? settings.default_payment_terms ?? "",
  );
  const [items, setItems] = useState<BillingInvoiceItemInput[]>(
    initialInvoice?.items?.length
      ? initialInvoice.items.map((it) => ({
          item_id: it.item_id ?? null,
          name: it.name,
          description: it.description ?? "",
          hsn_sac: it.hsn_sac ?? "",
          quantity: Number(it.quantity),
          unit_price: Number(it.unit_price),
          discount_amount: Number(it.discount_amount ?? 0),
          tax_rate: Number(it.tax_rate ?? 0),
        }))
      : [{ name: "", description: "", quantity: 1, unit_price: 0, tax_rate: 0 }],
  );
  const [saving, setSaving] = useState(false);
  const [createdInvoice, setCreatedInvoice] = useState<BillingInvoice | null>(null);
  const [paymentHistory, setPaymentHistory] = useState<BillingPayment[]>(
    initialInvoice?.payments ?? [],
  );
  const [savingItemIdx, setSavingItemIdx] = useState<number | null>(null);

  // Load CRM contacts for quick selector
  useEffect(() => {
    if (!open) return;
    const supabase = createClient();
    void supabase
      .from("contacts")
      .select("id, name, phone, email")
      .order("created_at", { ascending: false })
      .limit(100)
      .then(({ data }) => {
        if (data) setContacts(data as ContactOption[]);
      });
  }, [open]);

  // Load payment history when viewing an existing issued/paid invoice
  useEffect(() => {
    if (!open || !initialInvoice?.id || initialInvoice.status === "draft") return;
    void fetch(`/api/billing/invoices/${initialInvoice.id}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.invoice?.payments)) {
          setPaymentHistory(d.invoice.payments);
        }
      })
      .catch(() => undefined);
  }, [open, initialInvoice?.id, initialInvoice?.status]);

  // Account-scoped autosave draft in sessionStorage (for new invoices only)
  useEffect(() => {
    if (!open || initialInvoice || createdInvoice) return;
    try {
      const raw = sessionStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          customerName?: string;
          customerPhone?: string;
          customerEmail?: string;
          customerAddress?: string;
          customerGstin?: string;
          notes?: string;
          items?: BillingInvoiceItemInput[];
        };
        if (parsed.customerName && !customerName) {
          setCustomerName(parsed.customerName);
          if (parsed.customerPhone) setCustomerPhone(parsed.customerPhone);
          if (parsed.customerEmail) setCustomerEmail(parsed.customerEmail);
          if (parsed.customerAddress) setCustomerAddress(parsed.customerAddress);
          if (parsed.customerGstin) setCustomerGstin(parsed.customerGstin);
          if (parsed.notes) setNotes(parsed.notes);
          if (Array.isArray(parsed.items) && parsed.items.length > 0) {
            setItems(parsed.items);
          }
        }
      }
    } catch {
      // ignore storage errors
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draftKey]);

  useEffect(() => {
    if (!open || initialInvoice || createdInvoice) return;
    try {
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({
          customerName,
          customerPhone,
          customerEmail,
          customerAddress,
          customerGstin,
          notes,
          items,
        }),
      );
    } catch {
      // ignore
    }
  }, [
    open,
    draftKey,
    initialInvoice,
    createdInvoice,
    customerName,
    customerPhone,
    customerEmail,
    customerAddress,
    customerGstin,
    notes,
    items,
  ]);

  const computed = useMemo(
    () =>
      calculateInvoiceTotals({
        items,
        discount_type: discountType,
        discount_value: Number(discountValue) || 0,
        gst_mode: gstMode,
      }),
    [items, discountType, discountValue, gstMode],
  );

  const filteredContacts = useMemo(() => {
    if (!contactSearch.trim()) return contacts.slice(0, 20);
    const q = contactSearch.toLowerCase();
    return contacts
      .filter(
        (c) =>
          (c.name ?? "").toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          (c.email ?? "").toLowerCase().includes(q),
      )
      .slice(0, 20);
  }, [contacts, contactSearch]);

  async function handleSubmit(mode: "draft" | "issue") {
    if (!customerName.trim()) {
      toast.error("Customer name is required.");
      return;
    }
    const validItems = items.filter((i) => i.name.trim());
    if (validItems.length === 0) {
      toast.error("Add at least one invoice item.");
      return;
    }
    setSaving(true);
    try {
      const url = isEditingDraft
        ? `/api/billing/invoices/${initialInvoice!.id}`
        : "/api/billing/invoices";
      const method = isEditingDraft ? "PATCH" : "POST";
      const bodyPayload = isEditingDraft
        ? {
            action: mode === "issue" ? "issue_draft" : "update_draft",
            customer_name: customerName.trim(),
            customer_phone: customerPhone.trim() || null,
            customer_email: customerEmail.trim() || null,
            customer_address: customerAddress.trim() || null,
            customer_gstin: customerGstin.trim() || null,
            title: title.trim() || "Tax Invoice",
            reference_number: referenceNumber.trim() || null,
            issue_date: issueDate,
            due_date: dueDate,
            currency,
            discount_type: discountType,
            discount_value: Number(discountValue) || 0,
            gst_mode: gstMode,
            notes: notes.trim() || null,
            terms_and_conditions: terms.trim() || null,
            items: validItems,
          }
        : {
            idempotency_key: `inv:${Date.now()}:${customerName.trim().slice(0, 20)}`,
            contact_id: contactId,
            customer_name: customerName.trim(),
            customer_phone: customerPhone.trim() || null,
            customer_email: customerEmail.trim() || null,
            customer_address: customerAddress.trim() || null,
            customer_gstin: customerGstin.trim() || null,
            title: title.trim() || "Tax Invoice",
            reference_number: referenceNumber.trim() || null,
            issue_date: issueDate,
            due_date: dueDate,
            currency,
            mode,
            discount_type: discountType,
            discount_value: Number(discountValue) || 0,
            gst_mode: gstMode,
            notes: notes.trim() || null,
            terms_and_conditions: terms.trim() || null,
            items: validItems,
          };

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const json = await res.json();
      if (!res.ok || !json.invoice) {
        throw new Error(json.error || "Failed to save invoice");
      }

      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        // ignore
      }

      toast.success(
        mode === "draft" ? "Invoice saved as draft." : "Invoice created.",
      );
      setCreatedInvoice(json.invoice as BillingInvoice);
      onSaved(json.invoice as BillingInvoice);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save invoice");
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveCatalogItem(idx: number) {
    const item = items[idx];
    if (!item?.name.trim()) {
      toast.error("Enter an item name before saving to catalog.");
      return;
    }
    setSavingItemIdx(idx);
    try {
      const res = await fetch("/api/billing/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: item.name.trim(),
          description: item.description?.trim() || null,
          hsn_sac: item.hsn_sac?.trim() || null,
          unit_price: Number(item.unit_price) || 0,
          tax_rate: Number(item.tax_rate) || 0,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save item");
      toast.success(`"${item.name.trim()}" saved to item catalog.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save item");
    } finally {
      setSavingItemIdx(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[96vw] lg:max-w-6xl h-[92vh] flex flex-col p-0 overflow-hidden">
        <DialogHeader className="px-5 py-3.5 border-b border-border flex flex-row items-center justify-between">
          <DialogTitle className="text-base font-semibold">
            {createdInvoice
              ? `Invoice ${createdInvoice.invoice_number}`
              : isEditingDraft
                ? `Edit Draft ${initialInvoice?.invoice_number}`
                : "New Invoice"}
          </DialogTitle>
          <div className="flex lg:hidden rounded-lg border border-border p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMobileTab("editor")}
              className={`px-3 py-1 rounded-md font-medium ${
                mobileTab === "editor" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
              }`}
            >
              Editor
            </button>
            <button
              type="button"
              onClick={() => setMobileTab("preview")}
              className={`px-3 py-1 rounded-md font-medium ${
                mobileTab === "preview" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
              }`}
            >
              Preview
            </button>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* LEFT 45%: Editor */}
          <div
            className={`lg:w-[45%] border-r border-border overflow-y-auto p-5 space-y-5 ${
              mobileTab === "preview" ? "hidden lg:block" : "block"
            }`}
          >
            {/* CRM Contact Selector */}
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <Label className="text-xs font-semibold">
                Select CRM Contact (Optional — or enter one-time customer below)
              </Label>
              <Input
                placeholder="Search CRM contacts by name or phone..."
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                className="h-8 text-xs"
              />
              {filteredContacts.length > 0 && (
                <select
                  value={contactId ?? ""}
                  onChange={(e) => {
                    const id = e.target.value || null;
                    setContactId(id);
                    const found = contacts.find((c) => c.id === id);
                    if (found) {
                      setCustomerName(found.name || found.phone);
                      setCustomerPhone(found.phone);
                      setCustomerEmail(found.email ?? "");
                    }
                  }}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">— One-time / manual customer —</option>
                  {filteredContacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name || c.phone} ({c.phone})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Customer Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs">Customer Name *</Label>
                <Input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Aarav Sharma"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Phone</Label>
                <Input
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Email</Label>
                <Input
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs">Billing Address</Label>
                <Input
                  value={customerAddress}
                  onChange={(e) => setCustomerAddress(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Customer GSTIN (Optional)</Label>
                <Input
                  value={customerGstin}
                  onChange={(e) => setCustomerGstin(e.target.value.toUpperCase())}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Reference #</Label>
                <Input
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                />
              </div>
            </div>

            {/* Dates & Tax */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Issue Date</Label>
                <Input
                  type="date"
                  value={issueDate}
                  onChange={(e) => setIssueDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Due Date</Label>
                <Input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Currency</Label>
                <Input
                  maxLength={3}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">GST Mode</Label>
                <select
                  value={gstMode}
                  onChange={(e) => setGstMode(e.target.value as GstMode)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="none">No GST / Simple Tax</option>
                  <option value="cgst_sgst">CGST + SGST</option>
                  <option value="igst">IGST</option>
                </select>
              </div>
            </div>

            {/* Saved Items Quick Picker */}
            {savedItems.length > 0 && (
              <div className="space-y-1">
                <Label className="text-xs">Quick Add Saved Service/Item</Label>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const found = savedItems.find((s) => s.id === e.target.value);
                    if (!found) return;
                    setItems((prev) => [
                      ...prev.filter((p) => p.name.trim()),
                      {
                        item_id: found.id,
                        name: found.name,
                        description: found.description ?? "",
                        hsn_sac: found.hsn_sac ?? "",
                        quantity: 1,
                        unit_price: Number(found.unit_price),
                        tax_rate: Number(found.tax_rate),
                      },
                    ]);
                    e.target.value = "";
                  }}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">+ Insert saved item...</option>
                  {savedItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} — {formatMoney(it.unit_price, currency)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Line Items */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Line Items</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setItems((prev) => [
                      ...prev,
                      { name: "", description: "", quantity: 1, unit_price: 0, tax_rate: 0 },
                    ])
                  }
                  className="h-7 text-xs"
                >
                  <Plus className="mr-1 h-3 w-3" /> Add Item
                </Button>
              </div>
              <div className="space-y-2">
                {items.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-border p-2.5 space-y-2 bg-card"
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        placeholder="Item or service name *"
                        value={item.name}
                        onChange={(e) => {
                          const next = [...items];
                          next[idx] = { ...next[idx], name: e.target.value };
                          setItems(next);
                        }}
                        className="h-8 text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={savingItemIdx === idx}
                        onClick={() => void handleSaveCatalogItem(idx)}
                        className="h-8 px-2 text-[11px] text-muted-foreground hover:text-foreground shrink-0"
                        title="Save this item to catalog for future invoices"
                      >
                        {savingItemIdx === idx ? "..." : "Save"}
                      </Button>
                      {items.length > 1 && (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          onClick={() =>
                            setItems((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <span className="text-[10px] text-muted-foreground">Qty</span>
                        <Input
                          type="number"
                          min={0.01}
                          step="0.01"
                          value={item.quantity}
                          onChange={(e) => {
                            const next = [...items];
                            next[idx] = {
                              ...next[idx],
                              quantity: Number(e.target.value) || 0,
                            };
                            setItems(next);
                          }}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] text-muted-foreground">Unit Price</span>
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={item.unit_price}
                          onChange={(e) => {
                            const next = [...items];
                            next[idx] = {
                              ...next[idx],
                              unit_price: Number(e.target.value) || 0,
                            };
                            setItems(next);
                          }}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] text-muted-foreground">Tax %</span>
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          step="0.1"
                          value={item.tax_rate ?? 0}
                          onChange={(e) => {
                            const next = [...items];
                            next[idx] = {
                              ...next[idx],
                              tax_rate: Number(e.target.value) || 0,
                            };
                            setItems(next);
                          }}
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Discount & Notes */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Discount Type</Label>
                <select
                  value={discountType}
                  onChange={(e) =>
                    setDiscountType(e.target.value as "fixed" | "percent")
                  }
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="fixed">Fixed ({currency})</option>
                  <option value="percent">Percent (%)</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Discount Value</Label>
                <Input
                  type="number"
                  min={0}
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Customer Notes</Label>
              <Textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="text-xs"
              />
            </div>

            {isViewingExisting && (
              <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">Payment History</Label>
                  <span className="text-[11px] text-muted-foreground">
                    {paymentHistory.length} payment(s)
                  </span>
                </div>
                {paymentHistory.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No payments recorded yet.
                  </p>
                ) : (
                  <div className="divide-y divide-border text-xs">
                    {paymentHistory.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between py-1.5"
                      >
                        <div>
                          <p className="font-medium text-foreground capitalize">
                            {p.payment_method.replace("_", " ")}
                            {p.reference ? ` · ${p.reference}` : ""}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {p.payment_date}
                          </p>
                        </div>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {formatMoney(p.amount, currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* RIGHT 55%: Real-Time A4 Preview */}
          <div
            className={`lg:w-[55%] bg-muted/40 overflow-y-auto p-4 sm:p-6 ${
              mobileTab === "editor" ? "hidden lg:block" : "block"
            }`}
          >
            <InvoiceA4Preview
              branding={branding}
              invoiceNumber={
                createdInvoice?.invoice_number ??
                initialInvoice?.invoice_number ??
                `${settings.invoice_prefix}${settings.invoice_next_seq}`
              }
              title={title}
              issueDate={issueDate}
              dueDate={dueDate}
              currency={currency}
              customerName={customerName}
              customerPhone={customerPhone}
              customerEmail={customerEmail}
              customerAddress={customerAddress}
              customerGstin={customerGstin}
              items={computed.items}
              subtotal={computed.subtotal}
              discountAmount={computed.discount_amount}
              gstMode={gstMode}
              taxAmount={computed.tax_amount}
              cgstAmount={computed.cgst_amount}
              sgstAmount={computed.sgst_amount}
              igstAmount={computed.igst_amount}
              roundOff={computed.round_off}
              grandTotal={computed.grand_total}
              notes={notes}
              terms={terms}
            />
          </div>
        </div>

        {/* Bottom Sticky Bar */}
        <div className="border-t border-border bg-card px-5 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold">
            Total:{" "}
            <span className="text-primary">
              {formatMoney(computed.grand_total, currency)}
            </span>
          </div>

          {!createdInvoice ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => void handleSubmit("draft")}
              >
                Save Draft
              </Button>
              <Button
                type="button"
                disabled={saving}
                onClick={() => void handleSubmit("issue")}
              >
                {saving ? "Saving..." : isEditingDraft ? "Issue Invoice" : "Create Invoice"}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <a
                href={`/api/billing/invoices/${createdInvoice.id}/pdf`}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input px-3 text-xs font-medium hover:bg-muted"
              >
                <Download className="h-3.5 w-3.5" /> Download PDF
              </a>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => window.print()}
              >
                <Printer className="mr-1.5 h-3.5 w-3.5" /> Print
              </Button>
              {onOpenPayment && createdInvoice.status !== "draft" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenPayment(createdInvoice);
                  }}
                >
                  <Wallet className="mr-1.5 h-3.5 w-3.5" /> Record Payment
                </Button>
              )}
              {onOpenShare && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenShare(createdInvoice);
                  }}
                >
                  <Send className="mr-1.5 h-3.5 w-3.5" /> Share via WhatsApp
                </Button>
              )}
              {onDuplicate && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    onDuplicate(createdInvoice);
                  }}
                >
                  <Copy className="mr-1.5 h-3.5 w-3.5" /> Duplicate
                </Button>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
