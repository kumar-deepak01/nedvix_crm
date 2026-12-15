import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { assertCalendarEntitlement } from "@/lib/calendar/entitlements";
import { calendarErrorResponse } from "@/lib/calendar/service";
import { supabaseAdmin } from "@/lib/flows/admin-client";

export async function GET(request: Request) {
  let ctx;
  try {
    ctx = await requireRole("viewer");
  } catch (err) {
    return toErrorResponse(err);
  }

  try {
    await assertCalendarEntitlement(ctx.accountId);

    const { searchParams } = new URL(request.url);
    const contactSearch = searchParams.get("contact_search")?.trim() ?? "";
    const contactId = searchParams.get("contact_id")?.trim() ?? "";

    // Team members: agents only see themselves as assignable target.
    let membersQuery = ctx.supabase
      .from("profiles")
      .select("user_id, full_name, email, account_role")
      .eq("account_id", ctx.accountId)
      .order("full_name", { ascending: true });

    if (ctx.role === "agent") {
      membersQuery = membersQuery.eq("user_id", ctx.userId);
    }

    let contactsQuery = ctx.supabase
      .from("contacts")
      .select("id, name, phone, email")
      .eq("account_id", ctx.accountId)
      .order("updated_at", { ascending: false })
      .limit(25);

    if (contactSearch) {
      const escaped = contactSearch.replace(/[%_]/g, "");
      contactsQuery = contactsQuery.or(
        `name.ilike.%${escaped}%,phone.ilike.%${escaped}%,email.ilike.%${escaped}%`,
      );
    }

    let dealsQuery = ctx.supabase
      .from("deals")
      .select("id, title, value, currency, status, contact_id, conversation_id")
      .eq("account_id", ctx.accountId)
      .order("updated_at", { ascending: false })
      .limit(25);

    if (contactId) {
      dealsQuery = dealsQuery.eq("contact_id", contactId);
    }

    const [membersRes, contactsRes, dealsRes] = await Promise.all([
      membersQuery,
      contactsQuery,
      dealsQuery,
    ]);

    let contacts = (contactsRes.data ?? []) as Array<{
      id: string;
      name: string | null;
      phone: string;
      email: string | null;
    }>;
    let deals = (dealsRes.data ?? []) as Array<{
      id: string;
      title: string;
      value: number;
      currency: string | null;
      status: string | null;
      contact_id: string | null;
      conversation_id: string | null;
    }>;

    // For agents, exclude contacts/deals whose conversations are locked to other agents.
    if (ctx.role === "agent" && (contacts.length > 0 || deals.length > 0)) {
      let db = ctx.supabase;
      try {
        db = supabaseAdmin();
      } catch {
        // Test fallback
      }
      const contactIdsToCheck = [
        ...new Set([
          ...contacts.map((c) => c.id),
          ...(deals.map((d) => d.contact_id).filter(Boolean) as string[]),
        ]),
      ];
      if (contactIdsToCheck.length > 0) {
        const { data: convRows } = await db
          .from("conversations")
          .select("contact_id, assigned_agent_id")
          .eq("account_id", ctx.accountId)
          .in("contact_id", contactIdsToCheck);

        const convsByContact = new Map<string, Array<string | null>>();
        for (const row of (convRows ?? []) as Array<{
          contact_id: string;
          assigned_agent_id: string | null;
        }>) {
          const list = convsByContact.get(row.contact_id) ?? [];
          list.push(row.assigned_agent_id);
          convsByContact.set(row.contact_id, list);
        }

        const isAllowedContact = (cId: string | null): boolean => {
          if (!cId) return true;
          const assignees = convsByContact.get(cId);
          if (!assignees || assignees.length === 0) return true;
          return assignees.includes(ctx.userId);
        };

        contacts = contacts.filter((c) => isAllowedContact(c.id));
        deals = deals.filter((d) => isAllowedContact(d.contact_id));
      }
    }

    return NextResponse.json({
      members: membersRes.data ?? [],
      contacts,
      deals,
    });
  } catch (err) {
    return calendarErrorResponse(err);
  }
}
