"use client";

import { useState } from "react";
import { Send } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/lib/billing/calculations";
import type { BillingInvoice } from "@/lib/billing/types";

export function WhatsAppShareInvoiceModal({
  invoice,
  open,
  onOpenChange,
}: {
  invoice: BillingInvoice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [message, setMessage] = useState(() =>
    invoice
      ? `Hello ${invoice.customer_name}, here is your invoice ${invoice.invoice_number} for ${formatMoney(invoice.grand_total, invoice.currency)} (Balance due: ${formatMoney(invoice.balance_due, invoice.currency)}, Due date: ${invoice.due_date}).`
      : "",
  );
  const [attach, setAttach] = useState(false);
  const [sending, setSending] = useState(false);

  if (!invoice) return null;

  async function handleSend() {
    if (!invoice || sending) return;
    setSending(true);
    try {
      const res = await fetch(`/api/billing/invoices/${invoice.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmed: true,
          attach_pdf: attach,
          contact_id: invoice.contact_id ?? undefined,
          message_text: message.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "WhatsApp share failed");
      toast.success(attach ? "Invoice PDF sent via WhatsApp." : "Invoice summary sent via WhatsApp.");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to share via WhatsApp");
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Share Invoice via WhatsApp</DialogTitle>
          <DialogDescription>
            Recipient: <strong>{invoice.customer_name}</strong>
            {invoice.customer_phone ? ` (${invoice.customer_phone})` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {!invoice.contact_id && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
              This invoice is for a one-time customer without a linked CRM
              contact. Link a CRM contact to send via WhatsApp.
            </p>
          )}
          <Textarea
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          {invoice.status !== "draft" && invoice.status !== "cancelled" && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={attach} disabled={sending}
                onChange={(event) => setAttach(event.target.checked)} />
              Attach invoice PDF
            </label>
          )}
          {attach && message.trim().length > 1024 && (
            <p role="alert">Shorten the PDF caption to 1024 characters.</p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!invoice.contact_id || sending || (attach && message.trim().length > 1024)}
              onClick={() => void handleSend()}
            >
              <Send className="mr-1.5 h-3.5 w-3.5" />
              {sending ? "Sending..." : "Confirm & Send"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
