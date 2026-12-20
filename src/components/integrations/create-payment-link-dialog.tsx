"use client";

import { useState } from "react";
import { CreditCard, Copy, Check, Send, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface CreatePaymentLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  dealId?: string | null;
  conversationId?: string | null;
  defaultAmount?: number;
  defaultDescription?: string;
  onSendViaWhatsApp?: (messageText: string) => Promise<void> | void;
}

export function CreatePaymentLinkDialog({
  open,
  onOpenChange,
  contactId,
  contactName,
  contactPhone,
  contactEmail,
  dealId,
  conversationId,
  defaultAmount = 1000,
  defaultDescription = "",
  onSendViaWhatsApp,
}: CreatePaymentLinkDialogProps) {
  const [amount, setAmount] = useState(String(defaultAmount));
  const [currency, setCurrency] = useState("INR");
  const [description, setDescription] = useState(
    defaultDescription || `Payment${contactName ? ` for ${contactName}` : ""}`,
  );
  const [expiresHours, setExpiresHours] = useState("72");
  const [submitting, setSubmitting] = useState(false);
  const [sendingWa, setSendingWa] = useState(false);
  const [createdLink, setCreatedLink] = useState<{
    id: string;
    short_url: string;
    external_link_id: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount < 1) {
      toast.error("Enter a valid amount.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/integrations/razorpay/payment-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact_id: contactId ?? undefined,
          deal_id: dealId ?? undefined,
          conversation_id: conversationId ?? undefined,
          amount: numericAmount,
          currency: currency.toUpperCase(),
          description: description.trim() || "Payment Link",
          customer_name: contactName ?? undefined,
          customer_phone: contactPhone ?? undefined,
          customer_email: contactEmail ?? undefined,
          expires_in_hours: Math.max(1, Math.min(720, Number(expiresHours) || 72)),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.paymentLink) {
        throw new Error(json.error || "Failed to generate payment link");
      }
      setCreatedLink(json.paymentLink);
      toast.success("Razorpay payment link generated.");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to generate payment link",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopy() {
    if (!createdLink?.short_url) return;
    try {
      await navigator.clipboard.writeText(createdLink.short_url);
      setCopied(true);
      toast.success("Payment link copied");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Copy failed");
    }
  }

  async function handleSendWhatsApp() {
    if (!createdLink?.short_url || !onSendViaWhatsApp) return;
    setSendingWa(true);
    try {
      const text = `Hi${contactName ? ` ${contactName}` : ""}, please complete your payment of ${currency.toUpperCase()} ${amount} using this secure Razorpay link: ${createdLink.short_url}`;
      await onSendViaWhatsApp(text);
      toast.success("Payment link sent via WhatsApp.");
      onOpenChange(false);
    } catch {
      toast.error("Failed to send payment link via WhatsApp");
    } finally {
      setSendingWa(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-4 w-4 text-primary" />
            Create Razorpay Payment Link
          </DialogTitle>
          <DialogDescription className="text-xs">
            {contactName
              ? `Customer: ${contactName}${contactPhone ? ` (${contactPhone})` : ""}`
              : "Generate a verified Razorpay payment link. Sending via WhatsApp requires explicit confirmation."}
          </DialogDescription>
        </DialogHeader>

        {!createdLink ? (
          <form onSubmit={handleGenerate} className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 space-y-1">
                <Label className="text-xs">Amount</Label>
                <Input
                  type="number"
                  min={1}
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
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
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Description</Label>
              <Input
                maxLength={250}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Expires In (Hours)</Label>
              <Input
                type="number"
                min={1}
                max={720}
                value={expiresHours}
                onChange={(e) => setExpiresHours(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "Generating..." : "Generate Payment Link"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
              <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                Status: Created (Awaiting Payment)
              </p>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={createdLink.short_url}
                  className="text-xs font-mono"
                />
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  onClick={() => void handleCopy()}
                  aria-label="Copy payment link"
                >
                  {copied ? (
                    <Check className="h-4 w-4 text-emerald-500" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </Button>
                <a
                  href={createdLink.short_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-input hover:bg-muted"
                  aria-label="Open payment link"
                >
                  <ExternalLink className="h-4 w-4" />
                </a>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreatedLink(null)}
              >
                New Link
              </Button>
              {onSendViaWhatsApp && (
                <Button
                  type="button"
                  disabled={sendingWa}
                  onClick={() => void handleSendWhatsApp()}
                  className="gap-1.5"
                >
                  <Send className="h-3.5 w-3.5" />
                  {sendingWa ? "Sending..." : "Send via WhatsApp"}
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
