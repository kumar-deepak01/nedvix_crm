"use client";

import { useState } from "react";
import { toast } from "sonner";
import {
  deriveOrgEmployeePrefix,
  formatOrgEmployeeCode,
} from "@/lib/billing/calculations";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  EmploymentType,
  PayrollEmployee,
  PaymentMethod,
  SalaryType,
} from "@/lib/billing/types";

export function EmployeeModal({
  employee,
  accountName,
  nextEmployeeCode,
  open,
  onOpenChange,
  onSaved,
}: {
  employee: PayrollEmployee | null;
  accountName?: string;
  nextEmployeeCode?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const orgPrefix = deriveOrgEmployeePrefix(accountName);
  const autoEmployeeCode =
    nextEmployeeCode || formatOrgEmployeeCode(accountName, 101);
  const [customCodeEnabled, setCustomCodeEnabled] = useState(false);
  const [code, setCode] = useState(employee?.employee_code ?? "");
  const [fullName, setFullName] = useState(employee?.full_name ?? "");
  const [designation, setDesignation] = useState(employee?.designation ?? "");
  const [department, setDepartment] = useState(employee?.department ?? "");
  const [phone, setPhone] = useState(employee?.phone ?? "");
  const [waCountryCode, setWaCountryCode] = useState(
    employee?.whatsapp_country_code ?? "+91",
  );
  const [waNumber, setWaNumber] = useState(employee?.whatsapp_number ?? "");
  const [waConsent, setWaConsent] = useState(employee?.whatsapp_consent ?? false);
  const [waVerified, setWaVerified] = useState(
    employee?.whatsapp_verified ?? false,
  );
  const [email, setEmail] = useState(employee?.email ?? "");
  const [joiningDate, setJoiningDate] = useState(employee?.joining_date ?? "");
  const [employmentType, setEmploymentType] = useState<EmploymentType>(
    employee?.employment_type ?? "full_time",
  );
  const [salaryType, setSalaryType] = useState<SalaryType>(
    employee?.salary_type ?? "fixed_monthly",
  );
  const [salaryRate, setSalaryRate] = useState(
    String(employee?.salary_rate ?? employee?.basic_salary ?? 25000),
  );
  const [commissionRate, setCommissionRate] = useState(
    String(employee?.commission_rate ?? 0),
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    employee?.payment_method ?? "bank_transfer",
  );
  const [upiId, setUpiId] = useState(employee?.upi_id ?? "");
  const [bankName, setBankName] = useState(employee?.bank_details?.bank_name ?? "");
  const [accountNumber, setAccountNumber] = useState("");
  const [ifscCode, setIfscCode] = useState(employee?.bank_details?.ifsc_code ?? "");
  const [pan, setPan] = useState(employee?.pan ?? "");
  const [uan, setUan] = useState(employee?.uan ?? "");
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const rateNum = Math.max(0, Number(salaryRate) || 0);
      const payload: Record<string, unknown> = {
        ...(code.trim() ? { employee_code: code.trim() } : {}),
        full_name: fullName.trim(),
        designation: designation.trim() || null,
        department: department.trim() || null,
        phone: phone.trim() || null,
        whatsapp_country_code: waCountryCode.trim() || "+91",
        whatsapp_number: waNumber.trim() || null,
        whatsapp_consent: waConsent,
        whatsapp_verified: waVerified,
        email: email.trim() || null,
        joining_date: joiningDate || null,
        employment_type: employmentType,
        salary_type: salaryType,
        salary_rate: rateNum,
        commission_rate: Math.max(0, Math.min(100, Number(commissionRate) || 0)),
        basic_salary: rateNum,
        payment_method: paymentMethod,
        upi_id: upiId.trim() || null,
        pan: pan.trim() || null,
        uan: uan.trim() || null,
      };

      if (accountNumber.trim() || bankName.trim() || ifscCode.trim()) {
        payload.bank_details = {
          bank_name: bankName.trim(),
          ifsc_code: ifscCode.trim(),
          ...(accountNumber.trim() ? { account_number: accountNumber.trim() } : {}),
        };
      }

      const url = employee
        ? `/api/payroll/employees/${employee.id}`
        : "/api/payroll/employees";
      const res = await fetch(url, {
        method: employee ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save employee");
      toast.success(employee ? "Employee updated." : "Employee added.");
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save employee");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{employee ? "Edit Employee" : "Add Employee"}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={handleSubmit}
          autoComplete="off"
          data-lpignore="true"
          data-1p-ignore="true"
          data-form-type="other"
          className="space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Employee ID</Label>
                {!employee && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomCodeEnabled((v) => !v);
                      setCode("");
                    }}
                    className="text-[11px] text-primary hover:underline"
                  >
                    {customCodeEnabled ? "Use auto-generated" : "Custom ID"}
                  </button>
                )}
              </div>
              {employee || customCodeEnabled ? (
                <Input
                  name="emp_code_no_autofill"
                  autoComplete="off"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  placeholder={`${orgPrefix}101`}
                  value={code}
                  disabled={Boolean(employee)}
                  onChange={(e) => setCode(e.target.value)}
                />
              ) : (
                <Input
                  name="emp_code_readonly"
                  autoComplete="off"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  readOnly
                  value={autoEmployeeCode}
                  className="bg-muted/40 text-foreground font-medium cursor-default"
                />
              )}
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Full Name *</Label>
              <Input
                placeholder="Aarav Sharma"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Designation</Label>
              <Input
                placeholder="Senior Counsellor"
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Department</Label>
              <Input
                placeholder="Admissions"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">WhatsApp Number (with country code)</Label>
              <div className="flex gap-2">
                <Input
                  className="w-20"
                  placeholder="+91"
                  value={waCountryCode}
                  onChange={(e) => setWaCountryCode(e.target.value)}
                />
                <Input
                  placeholder="9876543210"
                  value={waNumber}
                  onChange={(e) => {
                    setWaNumber(e.target.value);
                    if (!phone) setPhone(e.target.value);
                  }}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Email</Label>
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="space-y-1 sm:col-span-2 flex flex-wrap gap-4 rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waConsent}
                  onChange={(e) => setWaConsent(e.target.checked)}
                />
                <span>WhatsApp salary slip consent granted</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waVerified}
                  onChange={(e) => setWaVerified(e.target.checked)}
                />
                <span>Verified WhatsApp recipient number</span>
              </label>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Joining Date</Label>
              <Input
                type="date"
                value={joiningDate}
                onChange={(e) => setJoiningDate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Employment Type</Label>
              <select
                value={employmentType}
                onChange={(e) => setEmploymentType(e.target.value as EmploymentType)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="full_time">Full-time</option>
                <option value="part_time">Part-time</option>
                <option value="intern">Intern</option>
                <option value="contract">Contract</option>
                <option value="freelancer">Freelancer</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Salary Type</Label>
              <select
                value={salaryType}
                onChange={(e) => setSalaryType(e.target.value as SalaryType)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="fixed_monthly">Fixed Monthly Salary</option>
                <option value="daily">Daily Wages</option>
                <option value="hourly">Hourly Payment</option>
                <option value="per_session">Per Class / Session</option>
                <option value="internship_stipend">Internship Stipend</option>
                <option value="commission">Commission-Based</option>
                <option value="fixed_plus_commission">Fixed + Commission</option>
                <option value="custom">Custom Structure</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">
                {salaryType === "daily"
                  ? "Daily Rate *"
                  : salaryType === "hourly"
                    ? "Hourly Rate *"
                    : salaryType === "per_session"
                      ? "Rate Per Session *"
                      : "Base / Monthly Rate *"}
              </Label>
              <Input
                type="number"
                min={0}
                value={salaryRate}
                onChange={(e) => setSalaryRate(e.target.value)}
                required
              />
            </div>
            {(salaryType === "commission" ||
              salaryType === "fixed_plus_commission") && (
              <div className="space-y-1">
                <Label className="text-xs">Default Commission (%)</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  value={commissionRate}
                  onChange={(e) => setCommissionRate(e.target.value)}
                />
              </div>
            )}
            <div className="space-y-1">
              <Label className="text-xs">Payment Method</Label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="bank_transfer">Bank Transfer</option>
                <option value="upi">UPI</option>
                <option value="cash">Cash</option>
                <option value="cheque">Cheque</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">UPI ID (Optional)</Label>
              <Input
                placeholder="name@upi"
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Bank Name (Optional)</Label>
              <Input value={bankName} onChange={(e) => setBankName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">
                Bank Account Number{" "}
                {employee?.bank_account_masked
                  ? `(${employee.bank_account_masked})`
                  : ""}
              </Label>
              <Input
                type="password"
                name="emp_bank_acct_val"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                placeholder={
                  employee ? "Enter to replace saved account" : "Account number"
                }
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">IFSC Code</Label>
              <Input
                value={ifscCode}
                onChange={(e) => setIfscCode(e.target.value.toUpperCase())}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">PAN / UAN (Optional)</Label>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  placeholder="PAN"
                  value={pan}
                  onChange={(e) => setPan(e.target.value.toUpperCase())}
                />
                <Input
                  placeholder="UAN"
                  value={uan}
                  onChange={(e) => setUan(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save Employee"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
