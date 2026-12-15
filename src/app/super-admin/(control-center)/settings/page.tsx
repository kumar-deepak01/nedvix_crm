import { ShieldCheck } from "lucide-react";
import { MfaEnrollmentCard } from "@/components/super-admin/mfa-enrollment-card";
import { MonitoringConfigCard } from "@/components/super-admin/monitoring-config-card";

export default function SuperAdminSettingsPage() {
  const mfaRequired = process.env.SUPER_ADMIN_REQUIRE_MFA === "true";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h2 className="text-xl font-bold tracking-tight text-foreground">
          Platform Settings
        </h2>
        <p className="text-sm text-muted-foreground">
          Security posture and environment status for the NEDVIXCRM Control Center.
        </p>
      </div>

      <div className="rounded-xl border border-border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-5 w-5 text-primary" />
          <h3 className="text-base font-semibold text-foreground">
            Authentication &amp; Security Controls
          </h3>
        </div>

        <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
          <div className="rounded-lg border border-border bg-card-2 p-4">
            <dt className="text-xs font-medium text-muted-foreground">
              Strict MFA Enforcement (SUPER_ADMIN_REQUIRE_MFA)
            </dt>
            <dd className="mt-1 font-semibold text-foreground">
              {mfaRequired
                ? "Enabled (AAL2 required for all admins)"
                : "Enforced when MFA is enrolled (set SUPER_ADMIN_REQUIRE_MFA=true for mandatory AAL2)"}
            </dd>
          </div>
          <div className="rounded-lg border border-border bg-card-2 p-4">
            <dt className="text-xs font-medium text-muted-foreground">
              Recent Authentication Window
            </dt>
            <dd className="mt-1 font-semibold text-foreground">
              30 minutes for sensitive admin mutations
            </dd>
          </div>
          <div className="rounded-lg border border-border bg-card-2 p-4">
            <dt className="text-xs font-medium text-muted-foreground">
              Rate Limiting
            </dt>
            <dd className="mt-1 font-semibold text-foreground">
              Distributed Postgres-backed (platform_rate_limits)
            </dd>
          </div>
          <div className="rounded-lg border border-border bg-card-2 p-4">
            <dt className="text-xs font-medium text-muted-foreground">
              CSRF Protection
            </dt>
            <dd className="mt-1 font-semibold text-foreground">
              Same-origin validation on all Control Center mutations
            </dd>
          </div>
        </dl>
      </div>

      <MfaEnrollmentCard />

      <MonitoringConfigCard />
    </div>
  );
}
