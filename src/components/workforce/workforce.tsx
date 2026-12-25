"use client";
import { useEffect, useState, useRef, type FormEvent } from "react";
import dynamic from "next/dynamic";
import type { Employee360Seed } from "@/components/workforce/employee-360-drawer";

const Employee360Drawer = dynamic(
  () =>
    import("@/components/workforce/employee-360-drawer").then(
      (m) => m.Employee360Drawer,
    ),
  { ssr: false },
);
import type {
  Day,
  Member,
  Pay,
  WorkingSession,
  WorkReport,
} from "@/lib/workforce/month";
import {
  calculateSlotHourlyEarnings,
  enumerateDatesDesc,
  labels,
  resolveEffectiveDayStatus,
  sumCompletedPayableHours,
  sumCompletedPayableSeconds,
  sumCompletedSessionHours,
} from "@/lib/workforce/month";
import type { MonthlyProrationPolicy } from "@/lib/billing/types";
import { formatMoney } from "@/lib/billing/calculations";
import "./workforce.css";

export async function workforce<T>(
  op: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch("/api/workforce", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, op }),
    cache: "no-store",
    signal,
  });
  if (op === "pdf" && r.ok) {
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "salary-slip.pdf";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return undefined as T;
  }
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Request failed");
  return data;
}
export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Unable to continue";
type Config = {
  slug: string;
  active: boolean;
  self_service: boolean;
  attendance_mode?: "single" | "multiple";
  work_reports_enabled?: boolean;
  full_day_min_hours?: number | null;
  half_day_min_hours?: number | null;
  slot_based_enabled?: boolean;
  slot_duration_minutes?: number;
  grace_period_minutes?: number;
  auto_checkout_enabled?: boolean;
  require_work_topic?: boolean;
  weekly_off: number;
  revision: number;
};
type Register = {
  staff: Member[];
  days: Day[];
  sessions?: WorkingSession[];
  reports?: WorkReport[];
  access: { employee_id: string; enabled: boolean; expires: string | null }[];
};
type Settings = {
  account: string;
  timezone: string;
  owner: boolean;
  today: string;
  portal: Config | null;
  name: string;
};
export const short = (n: string) =>
  n
    .split(" ")
    .slice(0, 2)
    .map((v) => v[0])
    .join("");

export const clock = (v?: string | null, tz?: string) =>
  v
    ? new Date(v).toLocaleTimeString("en-IN", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
type Edit = Pick<Day, "mark" | "hours" | "sessions" | "revision">;
export function RegisterBoard({
  slug,
  mode,
  onSelectEmployee,
}: {
  slug?: string;
  mode: "attendance" | "portal";
  onSelectEmployee?: (employee: Employee360Seed) => void;
}) {
  const [cfg, setCfg] = useState<Settings>(),
    [date, setDate] = useState(""),
    [reg, setReg] = useState<Register>(),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [search, setSearch] = useState(""),
    [draft, setDraft] = useState<Record<string, Edit>>({}),
    [busy, setBusy] = useState(false),
    [inv, setInv] = useState(""),
    [tick, setTick] = useState(0),
    [selected360, setSelected360] = useState<Employee360Seed | null>(null),
    [histEmp, setHistEmp] = useState(""),
    [histFrom, setHistFrom] = useState(""),
    [histTo, setHistTo] = useState(""),
    [histData, setHistData] = useState<{
      employee: Member & Partial<Pay>;
      can_view_salary: boolean;
      weekly_off: number;
      proration_policy: MonthlyProrationPolicy;
      days: Day[];
      sessions: WorkingSession[];
      work_reports: WorkReport[];
    } | null>(null),
    [histBusy, setHistBusy] = useState(false),
    histAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    let current = true;
    workforce<Settings>("settings", { slug })
      .then((x) => {
        if (current) {
          setCfg(x);
          setDate((v) => v || x.today);
          setHistFrom((v) => v || x.today);
          setHistTo((v) => v || x.today);
        }
      })
      .catch((e) => {
        if (current) setError(errorText(e));
      });
    return () => {
      current = false;
    };
  }, [slug, tick]);
  const p = cfg?.portal;
  useEffect(() => {
    let current = true;
    if (date && p?.active)
      workforce<Register>("register", { date, slug: p.slug })
        .then((r) => {
          if (current) setReg(r);
        })
        .catch((e) => {
          if (current) setError(errorText(e));
        });
    return () => {
      current = false;
    };
  }, [date, p, tick]);
  useEffect(() => {
    if (mode !== "attendance" || !histEmp || !histFrom || !histTo || !p?.active) {
      setHistData(null);
      return;
    }
    histAbortRef.current?.abort();
    const ac = new AbortController();
    histAbortRef.current = ac;
    setHistBusy(true);
    workforce<{
      employee: Member & Partial<Pay>;
      can_view_salary: boolean;
      weekly_off: number;
      proration_policy: MonthlyProrationPolicy;
      days: Day[];
      sessions: WorkingSession[];
      work_reports: WorkReport[];
    }>(
      "history",
      { slug: p.slug, employee: histEmp, from: histFrom, to: histTo },
      ac.signal,
    )
      .then((res) => {
        if (!ac.signal.aborted) setHistData(res);
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(errorText(e));
      })
      .finally(() => {
        if (!ac.signal.aborted) setHistBusy(false);
      });
    return () => ac.abort();
  }, [mode, histEmp, histFrom, histTo, p?.active, p?.slug]);
  const count = Object.keys(draft).length;
  useEffect(() => {
    if (!count) return;
    function stop(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [count]);
  async function change(op: string, body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setInv("");
    try {
      const x = await workforce<{ invite?: string }>(op, {
        account: cfg?.account,
        ...body,
        ...(op !== "configure" ? { slug: p?.slug } : {}),
      });
      if (x.invite)
        setInv(
          location.origin + "/p/" + p?.slug + "/employee#invite=" + x.invite,
        );
      setNotice(
        op === "save"
          ? "Attendance saved"
          : op === "invite"
            ? "Private activation link valid for one hour. Share only with the verified employee."
            : "Changes saved",
      );
      setReg(undefined);
      setDraft({});
      setTick((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function configure(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (
      p?.active &&
      !fd.get("active") &&
      !confirm("Pause all employee access and revoke sessions?")
    )
      return;
    void change("configure", {
      slug: fd.get("slug"),
      revision: p?.revision || 0,
      active: !!fd.get("active"),
      weekly_off: Number(fd.get("off")),
      self_service: !!fd.get("self"),
      attendance_mode:
        fd.get("attendance_mode") === "multiple" ? "multiple" : "single",
      work_reports_enabled: !!fd.get("work_reports_enabled"),
      slot_based_enabled: !!fd.get("slot_based_enabled"),
      slot_duration_minutes: fd.get("slot_duration_minutes")
        ? Number(fd.get("slot_duration_minutes"))
        : 90,
      grace_period_minutes: fd.get("grace_period_minutes")
        ? Number(fd.get("grace_period_minutes"))
        : 5,
      auto_checkout_enabled: !!fd.get("auto_checkout_enabled"),
      require_work_topic: !!fd.get("require_work_topic"),
      full_day_min_hours: fd.get("full_day_min_hours")
        ? Number(fd.get("full_day_min_hours"))
        : null,
      half_day_min_hours: fd.get("half_day_min_hours")
        ? Number(fd.get("half_day_min_hours"))
        : null,
    });
  }
  const people = (reg?.staff || []).filter((e) =>
    (e.full_name + " " + e.employee_code)
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const index = new Map(reg?.days.map((d) => [d.employee_id, d]));
  const current = (id: string) => draft[id] || index.get(id);
  const eligible = (m: Member) => !m.joining_date || m.joining_date <= date;
  const update = (id: string, patch: Partial<Edit>) => {
    const d = current(id);
    setDraft((prev) => ({
      ...prev,
      [id]: {
        mark: d?.mark || "present",
        revision: d?.revision || 0,
        hours: d?.hours ?? null,
        sessions: d?.sessions ?? null,
        ...patch,
      },
    }));
    setNotice("");
  };
  function save() {
    const reason = Object.values(draft).some((x) => x.revision)
      ? prompt("Reason for this update, e.g. checked attendance register")
      : "Initial mark";
    if (!reason?.trim()) return;
    void change("save", {
      date,
      changes: Object.entries(draft).map(([employee_id, d]) => ({
        employee_id,
        ...d,
        reason,
      })),
    });
  }
  const path = p ? "/p/" + p.slug : "";
  return (
    <div className="wf">
      {error && (
        <p role="alert">
          {error} {slug && <a href="/login">CRM sign in</a>}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {inv && (
        <div className="wbox">
          <input
            readOnly
            aria-label="Private invitation"
            value={inv}
            onFocus={(e) => e.target.select()}
          />
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(inv)
                .then(() => setNotice("Copied · share privately"))
                .catch(() => setError("Select and copy the link manually"))
            }
          >
            Copy invitation
          </button>{" "}
          <button
            onClick={() => {
              setInv("");
              setNotice("");
            }}
          >
            Hide
          </button>
        </div>
      )}
      {!cfg && !error && <p>Loading workspace…</p>}
      {cfg && mode === "portal" && cfg.owner && (
        <form
          key={p?.revision}
          onSubmit={configure}
          className="wbox wf-settings-stack"
        >
          <div className="wrow" style={{ margin: 0 }}>
            <div className="identity">
              <h2>{cfg.name} · Employee portal settings</h2>
              <small>
                Configure attendance rules, slot-based timers, work reports,
                and portal access.
              </small>
            </div>
            <button disabled={busy} className="wmain" type="submit">
              {p ? "Save settings" : "Launch portal"}
            </button>
          </div>

          <div className="wf-portal-grid">
            {/* 1. General settings */}
            <section className="wf-portal-section">
              <h3>1. General settings</h3>
              <div className="wf-field-grid">
                <label>
                  Portal ID
                  <input
                    required
                    name="slug"
                    minLength={3}
                    maxLength={48}
                    placeholder="myjeementor"
                    defaultValue={p?.slug}
                    readOnly={!!p}
                  />
                </label>
                <label>
                  Weekly off
                  <select name="off" defaultValue={p?.weekly_off ?? 0}>
                    {[
                      "Sunday",
                      "Monday",
                      "Tuesday",
                      "Wednesday",
                      "Thursday",
                      "Friday",
                      "Saturday",
                    ].map((s, i) => (
                      <option value={i} key={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="wf-check-row">
                <input
                  type="checkbox"
                  name="active"
                  defaultChecked={p?.active ?? true}
                />
                <span>Portal active (employees and HR can open links)</span>
              </label>
            </section>

            {/* 2. Attendance configuration */}
            <section className="wf-portal-section">
              <h3>2. Attendance configuration</h3>
              <div className="wf-field-grid">
                <label style={{ gridColumn: "1 / -1" }}>
                  Attendance mode
                  <select
                    name="attendance_mode"
                    defaultValue={p?.attendance_mode ?? "single"}
                  >
                    <option value="single">
                      Single check-in / check-out per day
                    </option>
                    <option value="multiple">
                      Multiple check-in / check-out per day
                    </option>
                  </select>
                </label>
                <label>
                  Full-day min hrs
                  <input
                    type="number"
                    name="full_day_min_hours"
                    min={0.5}
                    max={24}
                    step={0.5}
                    placeholder="Optional"
                    defaultValue={p?.full_day_min_hours ?? ""}
                  />
                </label>
                <label>
                  Half-day min hrs
                  <input
                    type="number"
                    name="half_day_min_hours"
                    min={0.5}
                    max={24}
                    step={0.5}
                    placeholder="Optional"
                    defaultValue={p?.half_day_min_hours ?? ""}
                  />
                </label>
              </div>
              <label className="wf-check-row">
                <input
                  type="checkbox"
                  name="self"
                  defaultChecked={p?.self_service}
                />
                <span>Allow employee self check-in &amp; check-out</span>
              </label>
            </section>

            {/* 3. Slot configuration */}
            <section className="wf-portal-section">
              <h3>3. Slot configuration</h3>
              <label className="wf-check-row">
                <input
                  type="checkbox"
                  name="slot_based_enabled"
                  defaultChecked={p?.slot_based_enabled ?? false}
                />
                <span>Enable slot-based attendance</span>
              </label>
              <div className="wf-field-grid">
                <label>
                  Payable slot (min)
                  <input
                    type="number"
                    name="slot_duration_minutes"
                    min={15}
                    max={720}
                    defaultValue={p?.slot_duration_minutes ?? 90}
                  />
                </label>
                <label>
                  Unpaid grace (min)
                  <input
                    type="number"
                    name="grace_period_minutes"
                    min={0}
                    max={60}
                    defaultValue={p?.grace_period_minutes ?? 5}
                  />
                </label>
              </div>
              <label className="wf-check-row">
                <input
                  type="checkbox"
                  name="auto_checkout_enabled"
                  defaultChecked={p?.auto_checkout_enabled ?? true}
                />
                <span>Automatic checkout after grace period</span>
              </label>
              <label className="wf-check-row">
                <input
                  type="checkbox"
                  name="require_work_topic"
                  defaultChecked={p?.require_work_topic ?? false}
                />
                <span>Require work topic before check-in</span>
              </label>
              <div className="wf-policy-preview">
                <b>Session policy preview:</b>{" "}
                {p?.slot_duration_minutes ?? 90} min payable slot +{" "}
                {p?.grace_period_minutes ?? 5} min unpaid grace ={" "}
                {(p?.slot_duration_minutes ?? 90) +
                  (p?.grace_period_minutes ?? 5)}{" "}
                min auto-checkout window.
              </div>
            </section>

            {/* 4. Work reports */}
            <section className="wf-portal-section">
              <h3>4. Work reports</h3>
              <label className="wf-check-row">
                <input
                  type="checkbox"
                  name="work_reports_enabled"
                  defaultChecked={p?.work_reports_enabled ?? true}
                />
                <span>Allow daily &amp; slot work reports</span>
              </label>
              <small>
                Work reports are independent of self check-in: employees can
                submit and edit work reports even when self check-in is disabled
                and HR marks attendance.
              </small>
            </section>
          </div>

          {/* 5. Portal links */}
          {p?.active && (
            <section className="wf-portal-section">
              <h3>5. Portal links</h3>
              <div className="wf-link-list">
                {[
                  {
                    label: "HR Register",
                    desc: "For owners and delegated HR attendance managers",
                    href: path + "/attendance?hr=1",
                  },
                  {
                    label: "Employee Dashboard",
                    desc: "Attendance, work reports, salary slips, and profile",
                    href: path + "/employee",
                  },
                  ...(p.self_service
                    ? [
                        {
                          label: "Self Check-in",
                          desc: "Direct employee check-in and slot timer view",
                          href: path + "/attendance",
                        },
                      ]
                    : []),
                ].map((item) => (
                  <div key={item.href} className="wf-link-row">
                    <div>
                      <b>{item.label}</b>
                      <small>{item.desc}</small>
                    </div>
                    <div className="wf-link-actions">
                      <button
                        type="button"
                        onClick={() => {
                          const abs =
                            typeof window !== "undefined"
                              ? window.location.origin + item.href
                              : item.href;
                          void navigator.clipboard
                            .writeText(abs)
                            .then(() =>
                              setNotice(`Copied ${item.label} link`),
                            )
                            .catch(() =>
                              setError("Select and copy the link manually"),
                            );
                        }}
                      >
                        Copy link
                      </button>
                      <a href={item.href} target="_blank" rel="noreferrer">
                        Open ↗
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </form>
      )}
      {cfg?.owner && mode === "portal" && p?.active && (
        <form
          className="wbox"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void change("delegate", {
              user: data.get("user"),
              enabled: data.get("access") === "grant",
            });
          }}
        >
          <h2>Delegate attendance</h2>
          <small>
            Use the HR team member’s CRM profile UUID. Share the HR register
            link with them. This permission does not grant salary access.
          </small>
          <div className="wrow">
            <input
              required
              name="user"
              aria-label="CRM profile UUID"
              placeholder="CRM profile UUID"
            />
            <select name="access" aria-label="Access">
              <option value="grant">Grant attendance</option>
              <option value="revoke">Revoke attendance</option>
            </select>
            <button disabled={busy}>Update access</button>
          </div>
        </form>
      )}
      {cfg && !p?.active && (
        <p>
          {cfg.owner
            ? p
              ? "Your Employee Portal is currently paused. Check Active above and click Save settings to re-enable access."
              : "Your Employee Portal is not launched yet. Enter a Portal ID above and click Launch portal to activate."
            : "Portal offline. Ask the owner to launch it under Employee Portal."}
        </p>
      )}
      {cfg && p?.active && (
        <>
          <section className="wbox">
            <div className="wrow">
              <h2>
                {mode === "portal" ? "Employee logins" : "Daily attendance"}
              </h2>
              <input
                type="search"
                aria-label="Search employees"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name or employee ID"
              />
              {mode === "attendance" && (
                <>
                  <input
                    type="date"
                    value={date}
                    max={cfg.today}
                    aria-label="Attendance date"
                    disabled={busy}
                    onChange={(e) => {
                      if (
                        e.target.value &&
                        (!count || confirm("Discard unsaved marks?"))
                      ) {
                        setReg(undefined);
                        setDraft({});
                        setDate(e.target.value);
                        setNotice("");
                      }
                    }}
                  />
                  <button
                    disabled={busy || !reg}
                    onClick={() =>
                      people
                        .filter((m) => eligible(m) && !current(m.id))
                        .forEach((m) => update(m.id, { mark: "present" }))
                    }
                  >
                    Mark unmarked present
                  </button>
                  <button
                    className="wmain"
                    disabled={!count || busy}
                    onClick={save}
                  >
                    Save {count || ""} changes
                  </button>
                </>
              )}
            </div>
            {mode === "attendance" && (
              <div className="wrow">
                {Object.entries(labels).map(([v, l]) => (
                  <span key={v} className={"wt " + v}>
                    {l} ·{" "}
                    {people.filter((m) => current(m.id)?.mark === v).length}
                  </span>
                ))}
              </div>
            )}
            {!reg && !error && <p>Loading employees…</p>}
            {reg && !people.length && <p>No active employees found.</p>}
            {people.map((m) => {
              const d = current(m.id),
                saved = index.get(m.id),
                empSessions = (reg?.sessions || []).filter(
                  (s) => s.employee_id === m.id,
                ),
                openEmpSession = empSessions.find(
                  (s) => s.status === "active" && !s.clock_out,
                ),
                empReport = (reg?.reports || []).find(
                  (r) => r.employee_id === m.id,
                ),
                acc = reg?.access.find((x) => x.employee_id === m.id);
              return (
                <div key={m.id} className="wrow person">
                  <span className="avatar">{short(m.full_name)}</span>
                  <div className="identity">
                    <button
                      type="button"
                      onClick={() => {
                        const seed: Employee360Seed = {
                          id: m.id,
                          full_name: m.full_name,
                          employee_code: m.employee_code,
                          designation: m.designation,
                          joining_date: m.joining_date,
                        };
                        if (onSelectEmployee) onSelectEmployee(seed);
                        else setSelected360(seed);
                      }}
                      style={{
                        background: "none",
                        border: 0,
                        padding: 0,
                        textAlign: "left",
                        cursor: "pointer",
                        font: "inherit",
                        fontWeight: 700,
                        color: "inherit",
                        textDecoration: "underline",
                        textUnderlineOffset: "3px",
                      }}
                    >
                      {m.full_name}
                    </button>
                    <small>
                      {m.employee_code} · {m.designation}
                    </small>
                    {empSessions.length > 0 ? (
                      <small>
                        {empSessions
                          .map(
                            (s) =>
                              `${clock(s.clock_in, cfg.timezone)}–${s.clock_out ? clock(s.clock_out, cfg.timezone) : "active"}${s.work_topic ? ` (${s.work_topic})` : ""}`,
                          )
                          .join(", ")}{" "}
                        ({sumCompletedSessionHours(empSessions)}h)
                      </small>
                    ) : saved?.clock_in ? (
                      <small>
                        {clock(saved.clock_in, cfg.timezone)} –{" "}
                        {clock(saved.clock_out, cfg.timezone)}
                      </small>
                    ) : null}
                    {empReport && (
                      <small>
                        Report: {empReport.content.slice(0, 140)}
                        {empReport.content.length > 140 ? "…" : ""}
                      </small>
                    )}
                    {mode === "attendance" && openEmpSession && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const reason = prompt(
                            "Reason for closing active session for " +
                              m.full_name,
                            "Closed by HR",
                          );
                          if (!reason?.trim()) return;
                          void change("session_admin", {
                            employee: m.id,
                            action: "close",
                            date,
                            session_id: openEmpSession.id,
                            clock_out: new Date().toISOString(),
                            reason: reason.trim(),
                          });
                        }}
                      >
                        Close open session
                      </button>
                    )}
                  </div>
                  {mode === "portal" ? (
                    <>
                      <span className="wt">
                        {acc?.enabled
                          ? acc.expires
                            ? "Invite issued"
                            : "Enabled"
                          : "Disabled"}
                      </span>
                      {cfg.owner && (
                        <>
                          <button
                            disabled={busy}
                            onClick={() => {
                              if (
                                !acc?.enabled ||
                                confirm(
                                  "Revoke the previous login and create a new invitation for " +
                                    m.full_name +
                                    "?",
                                )
                              )
                                void change("invite", { employee: m.id });
                            }}
                          >
                            {acc?.enabled ? "Reset login" : "Generate login"}
                          </button>
                          {acc?.enabled && (
                            <button
                              disabled={busy}
                              onClick={() => {
                                if (
                                  confirm(
                                    "Disable access for " + m.full_name + "?",
                                  )
                                )
                                  void change("disable", { employee: m.id });
                              }}
                            >
                              Disable
                            </button>
                          )}
                        </>
                      )}
                    </>
                  ) : !eligible(m) ? (
                    <small>Before joining</small>
                  ) : (
                    <fieldset disabled={busy} className="wrow">
                      <select
                        aria-label={m.full_name + " status"}
                        className={d?.mark || ""}
                        value={d?.mark || ""}
                        onChange={(e) =>
                          update(m.id, { mark: e.target.value as Day["mark"] })
                        }
                      >
                        <option disabled value="">
                          Unmarked
                        </option>
                        {Object.entries(labels).map(([k, l]) => (
                          <option disabled={k === "pending"} key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                      {(["hours", "sessions"] as const).map((k) => (
                        <label key={k}>
                          {k}
                          <input
                            type="number"
                            min={0}
                            max={k === "hours" ? 24 : 100}
                            step={k === "hours" ? 0.01 : 1}
                            value={d?.[k] ?? ""}
                            disabled={
                              !d ||
                              !["present", "half", "pending"].includes(d.mark)
                            }
                            onChange={(e) =>
                              update(m.id, {
                                [k]:
                                  e.target.value === ""
                                    ? null
                                    : Number(e.target.value),
                              })
                            }
                          />
                        </label>
                      ))}
                    </fieldset>
                  )}
                </div>
              );
            })}
          </section>
          {mode === "attendance" && reg && (
            <section className="wbox">
              <div className="wrow">
                <h2>Employee Attendance &amp; Work Reports</h2>
                <select
                  aria-label="Select employee for history"
                  value={histEmp}
                  onChange={(e) => setHistEmp(e.target.value)}
                >
                  <option value="">Select employee…</option>
                  {reg.staff.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.full_name} ({m.employee_code})
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  aria-label="History from"
                  value={histFrom}
                  max={cfg.today}
                  onChange={(e) => setHistFrom(e.target.value)}
                />
                <input
                  type="date"
                  aria-label="History to"
                  value={histTo}
                  max={cfg.today}
                  onChange={(e) => setHistTo(e.target.value)}
                />
              </div>
              {histBusy && <p>Loading history…</p>}
              {!histBusy && histData && (
                <>
                  {enumerateDatesDesc(histFrom, histTo).map((dt) => {
                    const dayRow = histData.days.find((x) => x.work_date === dt);
                    const dSess = histData.sessions.filter((s) => s.work_date === dt);
                    const dRep = histData.work_reports.find((r) => r.work_date === dt);
                    const hrs = sumCompletedSessionHours(dSess);
                    const payHrs = sumCompletedPayableHours(dSess);
                    const effStatus = resolveEffectiveDayStatus({
                      date: dt,
                      day: dayRow,
                      daySessions: dSess,
                      weekOff: histData.weekly_off ?? 0,
                      joiningDate: histData.employee.joining_date,
                    });
                    const effLabel =
                      effStatus === "active"
                        ? "Active"
                        : effStatus === "incomplete"
                          ? "Incomplete"
                          : effStatus in labels
                            ? labels[effStatus as keyof typeof labels]
                            : "Unmarked";
                    return (
                      <div key={dt} className="wrow person">
                        <div>
                          <b>{dt}</b> ·{" "}
                          <span className={"wt " + effStatus}>
                            {effLabel}
                          </span>{" "}
                          · <small>{hrs}h actual / {payHrs}h payable</small>
                          {dSess.length > 0 && (
                            <div>
                              <small>
                                Slots:{" "}
                                {dSess
                                  .map(
                                    (s) =>
                                      `#${s.session_number} ${clock(s.clock_in, cfg.timezone)}–${s.clock_out ? clock(s.clock_out, cfg.timezone) : "active"}${s.work_topic ? ` (${s.work_topic})` : ""}`,
                                  )
                                  .join(" | ")}
                              </small>
                            </div>
                          )}
                          {dRep && (
                            <div>
                              <small>
                                <b>Work report:</b> {dRep.content}
                              </small>
                            </div>
                          )}
                        </div>
                        {histData.can_view_salary &&
                          histData.employee.salary_type === "hourly" && (
                            <small>
                              Est.{" "}
                              {formatMoney(
                                calculateSlotHourlyEarnings(
                                  sumCompletedPayableSeconds(dSess),
                                  Number(histData.employee.salary_rate || 0),
                                ),
                                "INR",
                              )}
                            </small>
                          )}
                      </div>
                    );
                  })}
                </>
              )}
            </section>
          )}
        </>
      )}
      {!onSelectEmployee && selected360 && (
        <Employee360Drawer
          employee={selected360}
          onClose={() => setSelected360(null)}
          onAttendanceChanged={() => setTick((t) => t + 1)}
        />
      )}
    </div>
  );
}
