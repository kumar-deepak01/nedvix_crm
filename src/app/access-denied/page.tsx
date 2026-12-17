import { redirect } from "next/navigation";
import { resolveServerIdentity } from "@/lib/platform/identity";
import { AccessDeniedScreen } from "@/components/platform/access-denied-screen";

export const dynamic = "force-dynamic";

export default async function AccessDeniedPage() {
  const identity = await resolveServerIdentity();

  if (identity.kind === "unauthenticated") {
    redirect("/login");
  }
  if (
    identity.kind === "platform_only_admin" ||
    identity.kind === "organization_user" ||
    identity.kind === "organization_restricted" ||
    identity.kind === "dual_admin_and_org"
  ) {
    redirect(identity.defaultHomePath);
  }

  const reason =
    identity.kind === "inactive_platform_admin"
      ? "inactive_platform_admin"
      : identity.kind === "temporary_error"
        ? "temporary_error"
        : "no_access";

  return <AccessDeniedScreen reason={reason} detail={identity.errorMessage} />;
}
