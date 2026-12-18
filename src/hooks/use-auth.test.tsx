import React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AuthProvider,
  useAuth,
  type InitialAuthHydration,
} from "./use-auth";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    throw new Error("createClient should not run during SSR/initial hydration");
  },
}));

function Probe() {
  const auth = useAuth();
  return (
    <pre
      data-loading={String(auth.loading)}
      data-profile-loading={String(auth.profileLoading)}
      data-entitlements-loading={String(auth.entitlementsLoading)}
      data-status={auth.accountStatus}
      data-role={auth.accountRole ?? ""}
      data-restriction={auth.accountRestriction ?? ""}
      data-locked={auth.lockedModules.join(",")}
      data-can-manage={String(auth.canManageMembers)}
      data-can-send={String(auth.canSendMessages)}
    />
  );
}

function makeHydration(
  role: "owner" | "admin" | "agent",
  opts?: { status?: string; lockedModules?: InitialAuthHydration["lockedModules"] },
): InitialAuthHydration {
  return {
    user: { id: `user-${role}`, email: `${role}@org.test`, created_at: "2026-01-01T00:00:00Z" },
    profile: {
      id: `prof-${role}`,
      full_name: role.toUpperCase(),
      email: `${role}@org.test`,
      avatar_url: null,
      role: null,
      beta_features: [],
      account_id: "acc-1",
      account_role: role,
    },
    account: {
      id: "acc-1",
      name: "Test Org",
      default_currency: "INR",
      status: opts?.status ?? "active",
      activated_at: null,
      expires_at: null,
    },
    lockedModules: opts?.lockedModules ?? [],
  };
}

describe("AuthProvider server-verified hydration (P1)", () => {
  it("starts unhydrated with loading flags true when initialAuth is null", () => {
    const html = renderToString(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    expect(html).toContain('data-loading="true"');
    expect(html).toContain('data-profile-loading="true"');
    expect(html).toContain('data-entitlements-loading="true"');
    expect(html).toContain('data-status="loading"');
  });

  it("hydrates owner immediately with zero loading spinners", () => {
    const html = renderToString(
      <AuthProvider initialAuth={makeHydration("owner")}>
        <Probe />
      </AuthProvider>,
    );
    expect(html).toContain('data-loading="false"');
    expect(html).toContain('data-profile-loading="false"');
    expect(html).toContain('data-entitlements-loading="false"');
    expect(html).toContain('data-status="ready"');
    expect(html).toContain('data-role="owner"');
    expect(html).toContain('data-can-manage="true"');
    expect(html).toContain('data-can-send="true"');
  });

  it("hydrates admin and agent roles with accurate permissions", () => {
    const adminHtml = renderToString(
      <AuthProvider initialAuth={makeHydration("admin")}>
        <Probe />
      </AuthProvider>,
    );
    expect(adminHtml).toContain('data-role="admin"');
    expect(adminHtml).toContain('data-can-manage="true"');

    const agentHtml = renderToString(
      <AuthProvider initialAuth={makeHydration("agent")}>
        <Probe />
      </AuthProvider>,
    );
    expect(agentHtml).toContain('data-role="agent"');
    expect(agentHtml).toContain('data-can-manage="false"');
    expect(agentHtml).toContain('data-can-send="true"');
  });

  it("preserves organization restriction and locked modules from server hydration", () => {
    const html = renderToString(
      <AuthProvider
        initialAuth={makeHydration("owner", {
          status: "suspended",
          lockedModules: ["pipelines", "flows"],
        })}
      >
        <Probe />
      </AuthProvider>,
    );
    expect(html).toContain('data-restriction="ACCOUNT_SUSPENDED"');
    expect(html).toContain('data-locked="pipelines,flows"');
  });
});
