"use client";

import { useState } from "react";
import { toast } from "sonner";
import { formatMoney } from "@/lib/billing/calculations";
import type { PayrollEmployee } from "@/lib/billing/types";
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

export function BulkPayrollModal({
  open,
  onOpenChange,
  employees,
  currency,
  onGenerated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employees: PayrollEmployee[];
  currency: string;
  onGenerated: () => void;
}) {
  const now = new Date();
  const [payMonth, setPayMonth] = useState(now.getMonth() + 1);
  const [payYear, setPayYear] = useState(now.getFullYear());
  const [sendWhatsApp, setSendWhatsApp] = useState(false);
  const [rows, setRows] = useState(() =>
    employees
      .filter((e) => e.status === "active")
      .map((e) => ({
        selected: true,
        employee_id: e.id,
        name: e.full_name,
        code: e.employee_code,
        basic_salary: Number(e.basic_salary),
        additional_earnings: (e.default_earnings ?? []).reduce(
          (s, x) => s + Number(x.amount || 0),
          0,
        ),
        deductions: (e.default_deductions ?? []).reduce(
          (s, x) => s + Number(x.amount || 0),
          0,
        ),
        paid_days: 30,
        working_days: 30,
      })),
  );
  const [generating, setGenerating] = useState(false);

  async function handleGenerate() {
    const selected = rows.filter((r) => r.selected);
    if (selected.length === 0) {
      toast.error("Select at least one active employee.");
      return;
    }
    setGenerating(true);
    try {
      const res = await fetch("/api/payroll/salary-slips/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pay_month: payMonth,
          pay_year: payYear,
          issue_date: new Date().toISOString().slice(0, 10),
          send_whatsapp: sendWhatsApp,
          confirmed: true,
          entries: selected.map((s) => ({
            employee_id: s.employee_id,
            basic_salary: s.basic_salary,
            additional_earnings: s.additional_earnings,
            deductions: s.deductions,
            paid_days: s.paid_days,
            working_days: s.working_days,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Bulk generation failed");
      toast.success(
        `Generated ${json.created} salary slip(s)${
          json.skipped > 0 ? ` (${json.skipped} duplicate skipped)` : ""
        }.`,
      );
      onGenerated();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk generation failed");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Bulk Generate Salary Slips</DialogTitle>
          <DialogDescription>
            Review and adjust amounts before confirming. Duplicate issued slips
            for the same employee and pay month are automatically prevented.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-3 py-2">
          <div className="space-y-1">
            <Label className="text-xs">Pay Month</Label>
            <select
              value={payMonth}
              onChange={(e) => setPayMonth(Number(e.target.value))}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>
                  {new Date(2026, m - 1, 1).toLocaleString("en-US", {
                    month: "long",
                  })}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Year</Label>
            <Input
              type="number"
              value={payYear}
              onChange={(e) => setPayYear(Number(e.target.value))}
              className="h-8 w-24 text-xs"
            />
          </div>
          <label className="flex items-end pb-1.5 gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={sendWhatsApp}
              onChange={(e) => setSendWhatsApp(e.target.checked)}
            />
            <span>Send finalized slips on WhatsApp (verified &amp; consented only)</span>
          </label>
        </div>

        <div className="flex-1 overflow-auto border border-border rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/50 border-b border-border text-muted-foreground">
              <tr>
                <th className="p-2.5">Include</th>
                <th className="p-2.5">Employee</th>
                <th className="p-2.5">Basic</th>
                <th className="p-2.5">Add. Earnings</th>
                <th className="p-2.5">Deductions</th>
                <th className="p-2.5 text-right">Net Pay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r, idx) => {
                const net = Math.max(
                  0,
                  r.basic_salary + r.additional_earnings - r.deductions,
                );
                return (
                  <tr key={r.employee_id}>
                    <td className="p-2.5">
                      <input
                        type="checkbox"
                        checked={r.selected}
                        onChange={(e) => {
                          const next = [...rows];
                          next[idx] = { ...next[idx], selected: e.target.checked };
                          setRows(next);
                        }}
                      />
                    </td>
                    <td className="p-2.5 font-medium">
                      {r.name}{" "}
                      <span className="text-muted-foreground">({r.code})</span>
                    </td>
                    <td className="p-2.5">
                      <Input
                        type="number"
                        value={r.basic_salary}
                        onChange={(e) => {
                          const next = [...rows];
                          next[idx] = {
                            ...next[idx],
                            basic_salary: Number(e.target.value) || 0,
                          };
                          setRows(next);
                        }}
                        className="h-7 w-24 text-xs"
                      />
                    </td>
                    <td className="p-2.5">
                      <Input
                        type="number"
                        value={r.additional_earnings}
                        onChange={(e) => {
                          const next = [...rows];
                          next[idx] = {
                            ...next[idx],
                            additional_earnings: Number(e.target.value) || 0,
                          };
                          setRows(next);
                        }}
                        className="h-7 w-24 text-xs"
                      />
                    </td>
                    <td className="p-2.5">
                      <Input
                        type="number"
                        value={r.deductions}
                        onChange={(e) => {
                          const next = [...rows];
                          next[idx] = {
                            ...next[idx],
                            deductions: Number(e.target.value) || 0,
                          };
                          setRows(next);
                        }}
                        className="h-7 w-24 text-xs"
                      />
                    </td>
                    <td className="p-2.5 text-right font-semibold">
                      {formatMoney(net, currency)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex justify-end gap-2 pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={generating} onClick={() => void handleGenerate()}>
            {generating ? "Generating..." : "Confirm & Generate All"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
