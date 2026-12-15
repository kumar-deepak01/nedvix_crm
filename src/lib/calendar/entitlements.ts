/**
 * Calendar Plan / Entitlement Integration Point.
 *
 * The repository does not yet ship a Starter / Pro billing or plan-tier
 * table. Centralizing Calendar entitlement checks here ensures both UI
 * and API routes go through a single gate that can be wired to account
 * plan tiers later without touching Calendar business logic.
 */

export type CalendarFeature =
  | "calendar.core"
  | "calendar.event_types.custom"
  | "calendar.org_view";

export interface EntitlementResult {
  allowed: boolean;
  reason?: string;
}

export async function checkCalendarEntitlement(
  _accountId: string,
  _feature: CalendarFeature = "calendar.core",
): Promise<EntitlementResult> {
  // Pending product decision: Starter vs Pro allocation is not yet
  // defined in the codebase. Allow C1 Core Calendar by default.
  return { allowed: true };
}

export class EntitlementDeniedError extends Error {
  readonly status = 403 as const;
  readonly code = "ENTITLEMENT_DENIED" as const;
  constructor(message = "Calendar feature is not available on your current plan") {
    super(message);
    this.name = "EntitlementDeniedError";
  }
}

export async function assertCalendarEntitlement(
  accountId: string,
  feature: CalendarFeature = "calendar.core",
): Promise<void> {
  const result = await checkCalendarEntitlement(accountId, feature);
  if (!result.allowed) {
    throw new EntitlementDeniedError(result.reason);
  }
}
