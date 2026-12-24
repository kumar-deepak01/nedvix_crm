import {
  randomBytes,
  createHash,
  scrypt,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { requireBillingPermission } from "@/lib/billing/permissions";
import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  generateSalarySlipPdf,
  buildSalarySlipFilename,
} from "@/lib/billing/pdf";
import type { PayrollSalarySlip } from "@/lib/billing/types";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import { monthSummary, period } from "@/lib/workforce/month";

export const runtime = "nodejs";
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{2,47}$/);
const month = z.string().regex(/^20\d\d-(0[1-9]|1[012])$/);
const id = z.string().uuid(),
  day = z.iso.date();
const secret = () => randomBytes(32).toString("hex");
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const derive = (value: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      value,
      salt,
      64,
      { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 },
      (err, buf) => (err ? reject(err) : resolve(buf)),
    ),
  );
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers });
const deny = (error = "Access unavailable", status = 403) =>
  json({ error }, status);
const profile = "id,employee_code,full_name,designation,joining_date";
const pay =
  "id,employee_code,full_name,designation,joining_date,basic_salary,salary_type,salary_rate";
const fields =
  "work_date,employee_id,mark,revision,hours,sessions,clock_in,clock_out";
const edits = z
  .array(
    z.object({
      employee_id: id,
      mark: z.enum(["present", "absent", "half", "leave", "unpaid", "off"]),
      hours: z.number().min(0).max(24).nullable(),
      sessions: z.number().int().min(0).max(100).nullable(),
      revision: z.number().int().nonnegative(),
      reason: z.string().trim().max(240),
    }),
  )
  .min(1)
  .max(200);
const today = (tz: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: tz }).format(new Date());
export async function POST(req: NextRequest) {
  if (
    req.headers.get("origin") !== req.nextUrl.origin ||
    req.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return deny();
  try {
    const b = z.record(z.string(), z.unknown()).parse(await req.json());
    const op = z.string().parse(b.op),
      db = supabaseAdmin();
    if (
      [
        "settings",
        "delegate",
        "configure",
        "invite",
        "disable",
        "register",
        "save",
        "calculate",
      ].includes(op)
    ) {
      const { ctx, permissions } = await requireBillingPermission(
        op === "calculate" ? "payroll.generate" : "attendance.manage",
      );
      const a = ctx.accountId,
        owner = ctx.role === "owner";
      const [p, org] = await Promise.all([
        db
          .from("workforce_portals")
          .select("*")
          .eq("account_id", a)
          .maybeSingle(),
        resolveOrgBranding(db, a),
      ]);
      if (p.error) throw p.error;
      const portal = p.data;
      const allowNewPortalSlug = op === "configure" && !portal && owner;
      if (
        (b.slug && !allowNewPortalSlug && portal?.slug !== b.slug) ||
        (b.account && b.account !== a)
      )
        return deny();
      if (op === "delegate") {
        if (!owner) return deny();
        const { error } = await db.rpc("workforce_delegate", {
          a,
          u: ctx.userId,
          e: id.parse(b.user),
          enabled: z.boolean().parse(b.enabled),
        });
        return error
          ? deny("Enter a valid staff profile ID for this workspace.", 400)
          : json({ ok: true });
      }
      if (op === "configure") {
        if (!owner) return deny();
        const input = z
          .object({
            slug,
            active: z.boolean(),
            self_service: z.boolean(),
            weekly_off: z.number().int().min(0).max(6),
            revision: z.number().int(),
          })
          .parse(b);
        const { revision, ...values } = input;
        const q = portal
          ? db
              .from("workforce_portals")
              .update(values)
              .eq("account_id", a)
              .eq("revision", revision)
          : db.from("workforce_portals").insert({ ...values, account_id: a });
        const { error } = await q.select("slug").single();
        return error
          ? deny(
              "Check slug and revision. Weekly off is locked after the first register entry.",
              409,
            )
          : json({ ok: true });
      }
      if (op === "settings")
        return json({
          portal,
          owner,
          account: a,
          timezone: org.timezone,
          today: today(org.timezone),
          name: org.accountName,
        });
      if (!portal?.active)
        return deny("The owner must launch the portal first.");
      if (op === "save") {
        const { error } = await db.rpc("workforce_mark", {
          a,
          u: ctx.userId,
          d: day.parse(b.date),
          changes: edits.parse(b.changes),
        });
        return error
          ? deny(
              "Check date, correction reason and issued slips. Reload before retrying.",
              409,
            )
          : json({ ok: true });
      }
      if (op === "register") {
        const d = day.parse(b.date);
        const [staff, days, access] = await Promise.all([
          db
            .from("payroll_employees")
            .select(profile)
            .eq("account_id", a)
            .eq("status", "active")
            .order("full_name")
            .limit(201),
          db
            .from("workforce_days")
            .select(fields)
            .eq("account_id", a)
            .eq("work_date", d),
          owner
            ? db
                .from("workforce_access")
                .select("employee_id,enabled,expires")
                .eq("account_id", a)
            : Promise.resolve({ data: [], error: null }),
        ]);
        if (staff.error || days.error || access.error) throw Error();
        if (staff.data.length > 200)
          return deny(
            "Register currently supports up to 200 active employees.",
            409,
          );
        return json({
          staff: staff.data,
          days: days.data,
          access: access.data,
        });
      }
      const e = id.parse(b.employee);
      const emp = await db
        .from("payroll_employees")
        .select(pay)
        .eq("account_id", a)
        .eq("id", e)
        .eq("status", "active")
        .single();
      if (!emp.data) return deny();
      if (op === "calculate") {
        if (!permissions.has("payroll.view")) return deny();
        const m = month.parse(b.month);
        const rows = await db
          .from("workforce_days")
          .select(fields)
          .eq("account_id", a)
          .eq("employee_id", e)
          .gte("work_date", m + "-01")
          .lte("work_date", m + "-" + period(m).length);
        if (rows.error) throw rows.error;
        return json(
          monthSummary(
            m,
            portal.weekly_off,
            emp.data,
            rows.data,
            org.settings.monthly_proration_policy ?? "calendar_days",
          ),
        );
      }
      if (!owner) return deny();
      const invite = op === "invite" ? secret() : null;
      const { error } = await db
        .from("workforce_access")
        .upsert({
          account_id: a,
          employee_id: e,
          enabled: !!invite,
          invitation: invite ? digest(invite) : null,
          expires: invite ? new Date(Date.now() + 3600000).toISOString() : null,
          verifier: null,
          session_hash: null,
          session_until: null,
          version: randomUUID(),
        });
      if (error) throw error;
      await db
        .from("workforce_events")
        .insert({
          account_id: a,
          employee_id: e,
          actor: ctx.userId,
          action: op,
        });
      return json({ invite });
    }
    const s = slug.parse(b.slug),
      key = "__Host-workforce-" + s;
    const cookie = req.cookies.get(key)?.value;
    const hash = digest(cookie || "");
    const respond = (token: string) => {
      const res = json({ ok: true });
      res.cookies.set(key, token, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge: token ? 28800 : 0,
      });
      return res;
    };
    const { data: p } = await db
      .from("workforce_portals")
      .select("*")
      .eq("slug", s)
      .eq("active", true)
      .maybeSingle();
    if (!p || !(await isAccountActiveForBackground(p.account_id)))
      return deny();
    const a = p.account_id;
    if (op === "login") {
      const code = z.string().trim().min(1).max(128).parse(b.code),
        password = z.string().min(12).max(128).parse(b.password);
      const ip = req.headers.get("x-real-ip") || "unknown";
      for (const name of ["code:" + code.toLowerCase(), "ip:" + ip]) {
        const check = await db.rpc("workforce_attempt", {
          k: name.startsWith("ip:")
            ? "ip:" + digest(a + ":" + ip)
            : digest(a + ":" + name),
        });
        if (!check.data) return deny("Try again in 15 minutes.", 429);
      }
      const { data: emp } = await db
        .from("payroll_employees")
        .select("id")
        .eq("account_id", a)
        .eq("status", "active")
        .eq(code.includes("@") ? "email" : "employee_code", code)
        .maybeSingle();
      const { data: l } = await db
        .from("workforce_access")
        .select("*")
        .eq("account_id", a)
        .eq("employee_id", emp?.id ?? randomUUID())
        .eq("enabled", true)
        .maybeSingle();
      const invitation = b.invite
        ? digest(z.string().length(64).parse(b.invite))
        : null;
      if (!l || !emp) return deny();
      const salt = invitation
        ? secret()
        : l?.verifier?.split(":")[0] || secret();
      const keyBytes = await derive(password, salt);

      if (invitation) {
        if (
          l.invitation !== invitation ||
          !l.expires ||
          Date.parse(l.expires) <= Date.now()
        )
          return deny();
      } else if (
        !l.verifier ||
        !timingSafeEqual(keyBytes, Buffer.from(l.verifier.split(":")[1], "hex"))
      )
        return deny();
      const token = secret();
      const q = db
        .from("workforce_access")
        .update({
          session_hash: digest(token),
          session_until: new Date(Date.now() + 28800000).toISOString(),
          version: randomUUID(),
          ...(invitation
            ? {
                verifier: salt + ":" + keyBytes.toString("hex"),
                invitation: null,
                expires: null,
              }
            : {}),
        })
        .eq("account_id", a)
        .eq("employee_id", emp.id)
        .eq("version", l.version)
        .eq("enabled", true);
      if (invitation)
        q.eq("invitation", invitation).gt("expires", new Date().toISOString());
      const saved = await q.select("employee_id").single();
      if (!saved.data) return deny();
      await db
        .from("workforce_limits")
        .delete()
        .eq("bucket", digest(a + ":code:" + code.toLowerCase()));
      return respond(token);
    }
    if (!cookie) return deny("Please sign in.", 401);
    const { data: l } = await db
      .from("workforce_access")
      .select("employee_id")
      .eq("account_id", a)
      .eq("session_hash", hash)
      .eq("enabled", true)
      .gt("session_until", new Date().toISOString())
      .maybeSingle();
    if (!l) return deny("Please sign in.", 401);
    const e = l.employee_id;
    if (op === "logout") {
      const out = await db
        .from("workforce_access")
        .update({ session_hash: null })
        .eq("account_id", a)
        .eq("employee_id", e)
        .eq("session_hash", hash);
      if (out.error) throw out.error;
      return respond("");
    }
    const { data: emp } = await db
      .from("payroll_employees")
      .select(pay)
      .eq("account_id", a)
      .eq("id", e)
      .eq("status", "active")
      .single();
    if (!emp) return deny();
    if (op === "in" || op === "out") {
      const { error } = await db.rpc("workforce_punch", {
        a,
        e,
        h: hash,
        checkout: op === "out",
      });
      return error
        ? deny("Punch unavailable. Refresh or contact HR.", 409)
        : json({ ok: true });
    }
    const org = await resolveOrgBranding(db, a);
    const slips = () => db.from("payroll_salary_slips");
    if (op === "pdf") {
      const { data: slip } = await slips()
        .select("*,items:payroll_salary_slip_items(*)")
        .eq("account_id", a)
        .eq("employee_id", e)
        .eq("id", id.parse(b.id))
        .in("status", ["issued", "paid"])
        .single();
      if (!slip) return deny();
      const fallback = (slip as PayrollSalarySlip).branding_snapshot?.business_name?.trim()
        ? undefined
        : org.snapshot;
      const bytes = await generateSalarySlipPdf(
        slip as PayrollSalarySlip,
        fallback,
      );
      return new Response(new Uint8Array(bytes), {
        headers: {
          ...headers,
          "Content-Type": "application/pdf",
          "Content-Disposition":
            'attachment; filename="' + buildSalarySlipFilename(slip) + '"',
        },
      });
    }
    if (op !== "me") return deny();
    const date = today(org.timezone),
      m = month.parse(b.month || date.slice(0, 7));
    const [days, history] = await Promise.all([
      db
        .from("workforce_days")
        .select(fields)
        .eq("account_id", a)
        .eq("employee_id", e)
        .gte("work_date", m + "-01")
        .lte("work_date", m + "-" + period(m).length),
      slips()
        .select("id,pay_month,pay_year,net_pay,status,slip_number")
        .eq("account_id", a)
        .eq("employee_id", e)
        .in("status", ["paid", "issued"])
        .order("pay_year", { ascending: false })
        .order("pay_month", { ascending: false })
        .limit(60),
    ]);
    if (days.error || history.error) throw Error();
    return json({
      name: org.accountName,
      logo: org.snapshot.logo_url,
      employee: emp,
      timezone: org.timezone,
      date,
      days: days.data,
      history: history.data,
      self: p.self_service,
      summary: monthSummary(
        m,
        p.weekly_off,
        emp,
        days.data,
        org.settings.monthly_proration_policy ?? "calendar_days",
      ),
    });
  } catch (err) {
    if (err instanceof z.ZodError) return deny("Check your entries.", 400);
    return deny("Unable to complete request. Check access and setup.", 403);
  }
}
