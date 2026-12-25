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
  DateRangePreset,
  Day,
  EmployeeProfileData,
  Member,
  monthSummary,
  Pay,
  WorkingSession,
  WorkReport,
} from "@/lib/workforce/month";
import {
  calculateSlotHourlyEarnings,
  computeDailyEarningsSummary,
  computeMonthlyEarningsBreakdown,
  enumerateDatesDesc,
  labels,
  period,
  resolveDateRangePreset,
  sessionPayableSeconds,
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
const errorText = (e: unknown) =>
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
const short = (n: string) =>
  n
    .split(" ")
    .slice(0, 2)
    .map((v) => v[0])
    .join("");
function formatDurationSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}
function WorkingTimer({
  clockIn,
  scheduledEndAt,
  autoCheckoutAt,
  timezone,
}: {
  clockIn: string;
  scheduledEndAt?: string | null;
  autoCheckoutAt?: string | null;
  timezone: string;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [clockIn]);
  const startMs = Date.parse(clockIn);
  const elapsed = Math.max(0, (nowMs - startMs) / 1000);
  const schedMs = scheduledEndAt ? Date.parse(scheduledEndAt) : null;
  const autoMs = autoCheckoutAt ? Date.parse(autoCheckoutAt) : null;
  const inGrace = schedMs !== null && nowMs >= schedMs && (autoMs === null || nowMs < autoMs);
  const expired = autoMs !== null && nowMs >= autoMs;
  return (
    <span aria-live="off">
      <b>{formatDurationSeconds(elapsed)}</b>
      {schedMs !== null && nowMs < schedMs && (
        <> · Remaining {formatDurationSeconds((schedMs - nowMs) / 1000)} (ends {clock(scheduledEndAt, timezone)})</>
      )}
      {inGrace && autoMs !== null && (
        <>
          {" · "}
          <b>Your working slot is complete. Please check out.</b>{" "}
          (Unpaid grace left {formatDurationSeconds((autoMs - nowMs) / 1000)}, auto-checkout at{" "}
          {clock(autoCheckoutAt, timezone)})
        </>
      )}
      {expired && (
        <>
          {" · "}
          <b>Slot expired locally at {clock(autoCheckoutAt, timezone)}</b> (finalizes on next sync/action)
        </>
      )}
    </span>
  );
}
const clock = (v?: string | null, tz?: string) =>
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
        <form key={p?.revision} onSubmit={configure} className="wbox">
          <h2>{cfg.name} · Employee portal</h2>
          <div className="wrow">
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
            <label>
              Attendance mode
              <select
                name="attendance_mode"
                defaultValue={p?.attendance_mode ?? "single"}
              >
                <option value="single">Single check-in / check-out per day</option>
                <option value="multiple">Multiple check-in / check-out per day</option>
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
            <label>
              <input
                type="checkbox"
                name="slot_based_enabled"
                defaultChecked={p?.slot_based_enabled ?? false}
              />{" "}
              Enable slot-based attendance
            </label>
            <label>
              Slot duration (min)
              <input
                type="number"
                name="slot_duration_minutes"
                min={15}
                max={720}
                defaultValue={p?.slot_duration_minutes ?? 90}
              />
            </label>
            <label>
              Grace period (min, unpaid)
              <input
                type="number"
                name="grace_period_minutes"
                min={0}
                max={60}
                defaultValue={p?.grace_period_minutes ?? 5}
              />
            </label>
            <label>
              <input
                type="checkbox"
                name="auto_checkout_enabled"
                defaultChecked={p?.auto_checkout_enabled ?? true}
              />{" "}
              Automatic checkout
            </label>
            <label>
              <input
                type="checkbox"
                name="require_work_topic"
                defaultChecked={p?.require_work_topic ?? false}
              />{" "}
              Require work topic before check-in
            </label>
            <label>
              <input
                type="checkbox"
                name="work_reports_enabled"
                defaultChecked={p?.work_reports_enabled ?? true}
              />{" "}
              Allow daily work reports
            </label>
            <label>
              <input
                type="checkbox"
                name="self"
                defaultChecked={p?.self_service}
              />{" "}
              Allow self check-in
            </label>
            <label>
              <input
                type="checkbox"
                name="active"
                defaultChecked={p?.active ?? true}
              />{" "}
              Active
            </label>
            <button disabled={busy} className="wmain">
              {p ? "Save settings" : "Launch portal"}
            </button>
          </div>
          {p?.active && (
            <div className="wrow">
              <a
                href={path + "/attendance?hr=1"}
                target="_blank"
                rel="noreferrer"
              >
                HR register ↗
              </a>
              <a href={path + "/employee"} target="_blank" rel="noreferrer">
                Employee dashboard ↗
              </a>
              {p.self_service && (
                <a href={path + "/attendance"} target="_blank" rel="noreferrer">
                  Self check-in ↗
                </a>
              )}
            </div>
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
                    return (
                      <div key={dt} className="wrow person">
                        <div>
                          <b>{dt}</b> ·{" "}
                          <span className={"wt " + (dayRow?.mark || "missing")}>
                            {dayRow ? labels[dayRow.mark] : "Unmarked"}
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
type Mine = {
  name: string;
  logo: string | null;
  employee: Pay & { department?: string | null; updated_at?: string };
  timezone: string;
  date: string;
  days: Day[];
  sessions?: WorkingSession[];
  active_session?: WorkingSession | null;
  work_reports?: WorkReport[];
  self: boolean;
  work_reports_enabled?: boolean;
  weekly_off?: number;
  proration_policy?: MonthlyProrationPolicy;
  attendance_mode?: "single" | "multiple";
  slot_based_enabled?: boolean;
  slot_duration_minutes?: number;
  grace_period_minutes?: number;
  auto_checkout_enabled?: boolean;
  require_work_topic?: boolean;
  summary: ReturnType<typeof monthSummary>;
  history: {
    id: string;
    slip_number: string;
    pay_month: number;
    pay_year: number;
    issue_date?: string;
    net_pay: number;
    status: string;
    payment_date?: string | null;
  }[];
};
type EmployeeDashboardTab =
  | "overview"
  | "attendance"
  | "reports"
  | "earnings"
  | "slips"
  | "profile";
export function Personal({ slug, punch }: { slug: string; punch: boolean }) {
  const [me, setMe] = useState<Mine>(),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [invite, setInvite] = useState(""),
    [topic, setTopic] = useState(""),
    [reportText, setReportText] = useState(""),
    [reportDirty, setReportDirty] = useState(false),
    [preset, setPreset] = useState<DateRangePreset>("this_month"),
    [customFrom, setCustomFrom] = useState(""),
    [customTo, setCustomTo] = useState(""),
    [expandedDate, setExpandedDate] = useState<string | null>(null),
    [rangeCache, setRangeCache] = useState<
      Record<
        string,
        { days: Day[]; sessions: WorkingSession[]; work_reports: WorkReport[] }
      >
    >({}),
    [rangeBusy, setRangeBusy] = useState(false),
    [tab, setTab] = useState<EmployeeDashboardTab>("overview"),
    [slipsPage, setSlipsPage] = useState<{
      items: Mine["history"];
      hasMore: boolean;
      loaded: boolean;
      loading: boolean;
    }>({ items: [], hasMore: false, loaded: false, loading: false }),
    [profileCache, setProfileCache] = useState<{
      key: string;
      fetchedAt: number;
      data: EmployeeProfileData;
    } | null>(null),
    [revealedProfile, setRevealedProfile] =
      useState<EmployeeProfileData | null>(null),
    [profileBusy, setProfileBusy] = useState(false),
    rangeAbortRef = useRef<AbortController | null>(null),
    slipsAbortRef = useRef<AbortController | null>(null),
    profileAbortRef = useRef<AbortController | null>(null),
    seq = useRef(0);
  async function load(month?: string) {
    const n = ++seq.current;
    try {
      const data = await workforce<Mine>("me", { slug, month });
      if (n === seq.current) {
        setMe(data);
        setRangeCache({});
        const todayRep = (data.work_reports ?? []).find(
          (r) => r.work_date === data.date,
        );
        setReportText(todayRep?.content ?? "");
        setReportDirty(false);
        setCustomFrom((v) => v || data.date.slice(0, 7) + "-01");
        setCustomTo((v) => v || data.date);
        setError("");
      }
    } catch {
      if (n === seq.current) setMe(undefined);
    } finally {
      if (n === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
    setTab("overview");
    setSlipsPage({ items: [], hasMore: false, loaded: false, loading: false });
    setProfileCache(null);
    setRevealedProfile(null);
    const code = new URLSearchParams(location.hash.slice(1)).get("invite");
    if (code) {
      history.replaceState(null, "", location.pathname);
      setInvite(code);
      setBusy(false);
    } else void load();
    function hide() {
      setMe(undefined);
      seq.current++;
    }
    function show(e: PageTransitionEvent) {
      if (e.persisted) void load();
    }
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      seq.current++;
      slipsAbortRef.current?.abort();
      profileAbortRef.current?.abort();
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
    // Reinitialize only when the tenant changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  async function act(op: string, data: Record<string, unknown> = {}) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const payload =
        op === "in" || op === "out"
          ? {
              ...data,
              idempotency_key:
                typeof crypto !== "undefined" && crypto.randomUUID
                  ? crypto.randomUUID()
                  : `${op}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            }
          : data;
      const res = await workforce<{
        session?: WorkingSession;
        day?: Day;
        report?: WorkReport;
        attendance_mode?: "single" | "multiple";
        self_service?: boolean;
      }>(op, { slug, ...payload });
      if (op === "logout") {
        seq.current++;
        slipsAbortRef.current?.abort();
        profileAbortRef.current?.abort();
        setMe(undefined);
        setRangeCache({});
        setSlipsPage({
          items: [],
          hasMore: false,
          loaded: false,
          loading: false,
        });
        setProfileCache(null);
        setRevealedProfile(null);
        setTab("overview");
        return;
      }
      if (op === "report" && res.report && me) {
        const savedRep = res.report;
        setMe((prev) => {
          if (!prev) return prev;
          const prevReps = prev.work_reports ?? [];
          const exists = prevReps.some((r) => r.work_date === savedRep.work_date);
          return {
            ...prev,
            work_reports: exists
              ? prevReps.map((r) =>
                  r.work_date === savedRep.work_date ? savedRep : r,
                )
              : [savedRep, ...prevReps],
          };
        });
        setRangeCache({});
        setReportText(savedRep.content);
        setReportDirty(false);
        setNotice("Work report saved");
        return;
      }
      if ((op === "in" || op === "out") && res.session && me) {
        const nextSession = res.session;
        const nextDay = res.day;
        if (op === "in") setTopic("");
        setMe((prev) => {
          if (!prev) return prev;
          const prevSessions = prev.sessions ?? [];
          const hasSession = prevSessions.some((s) => s.id === nextSession.id);
          const nextSessions = hasSession
            ? prevSessions.map((s) => (s.id === nextSession.id ? nextSession : s))
            : [...prevSessions, nextSession];
          const nextDays = nextDay
            ? prev.days.some((d) => d.work_date === nextDay.work_date)
              ? prev.days.map((d) =>
                  d.work_date === nextDay.work_date ? nextDay : d,
                )
              : [...prev.days, nextDay]
            : prev.days;
          return {
            ...prev,
            days: nextDays,
            sessions: nextSessions,
            active_session: op === "in" ? nextSession : null,
            self: res.self_service ?? prev.self,
            attendance_mode: res.attendance_mode ?? prev.attendance_mode,
          };
        });
        setRangeCache({});
        return;
      }
      if (op !== "pdf") {
        setInvite("");
        await load();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const activeRange =
    me && preset !== "custom"
      ? resolveDateRangePreset(preset, me.date)
      : { from: customFrom, to: customTo };
  const loadedMonthPrefix = me ? me.summary.month : "";
  const isRangeInsideLoadedMonth = Boolean(
    me &&
      activeRange.from &&
      activeRange.to &&
      activeRange.from.startsWith(loadedMonthPrefix) &&
      activeRange.to.startsWith(loadedMonthPrefix),
  );
  const rangeKey =
    activeRange.from && activeRange.to
      ? `${slug}:${activeRange.from}:${activeRange.to}`
      : "";
  useEffect(() => {
    if (
      !me ||
      isRangeInsideLoadedMonth ||
      !activeRange.from ||
      !activeRange.to ||
      activeRange.from > activeRange.to ||
      rangeCache[rangeKey]
    ) {
      return;
    }
    rangeAbortRef.current?.abort();
    const ac = new AbortController();
    rangeAbortRef.current = ac;
    setRangeBusy(true);
    workforce<{
      days: Day[];
      sessions: WorkingSession[];
      work_reports: WorkReport[];
    }>(
      "history",
      { slug, from: activeRange.from, to: activeRange.to },
      ac.signal,
    )
      .then((res) => {
        if (!ac.signal.aborted) {
          setRangeCache((prev) => ({ ...prev, [rangeKey]: res }));
        }
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(errorText(e));
      })
      .finally(() => {
        if (!ac.signal.aborted) setRangeBusy(false);
      });
    return () => ac.abort();
  }, [
    me,
    slug,
    isRangeInsideLoadedMonth,
    activeRange.from,
    activeRange.to,
    rangeKey,
    rangeCache,
  ]);
  const profileCacheKey = me
    ? `${slug}:${me.employee.id}:${me.employee.updated_at ?? ""}`
    : "";
  async function loadSlips(offset: number, append: boolean) {
    slipsAbortRef.current?.abort();
    const ac = new AbortController();
    slipsAbortRef.current = ac;
    setSlipsPage((prev) => ({ ...prev, loading: true }));
    try {
      const res = await workforce<{
        slips: Mine["history"];
        has_more: boolean;
      }>("slips", { slug, limit: 12, offset }, ac.signal);
      if (!ac.signal.aborted) {
        setSlipsPage((prev) => ({
          items: append ? [...prev.items, ...res.slips] : res.slips,
          hasMore: res.has_more,
          loaded: true,
          loading: false,
        }));
      }
    } catch (e) {
      if (!ac.signal.aborted) {
        setSlipsPage((prev) => ({ ...prev, loading: false }));
        setError(errorText(e));
      }
    }
  }
  async function loadProfile(reveal: boolean) {
    if (!me) return;
    const key = `${slug}:${me.employee.id}:${me.employee.updated_at ?? ""}`;
    profileAbortRef.current?.abort();
    const ac = new AbortController();
    profileAbortRef.current = ac;
    setProfileBusy(true);
    try {
      const res = await workforce<{ profile: EmployeeProfileData }>(
        "profile",
        { slug, reveal },
        ac.signal,
      );
      if (!ac.signal.aborted) {
        if (reveal) {
          setRevealedProfile(res.profile);
        } else {
          setProfileCache({ key, fetchedAt: Date.now(), data: res.profile });
          setRevealedProfile(null);
        }
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(errorText(e));
    } finally {
      if (!ac.signal.aborted) setProfileBusy(false);
    }
  }
  useEffect(() => {
    if (punch || !me || tab !== "slips" || slipsPage.loaded || slipsPage.loading) {
      return;
    }
    void loadSlips(0, false);
    return () => {
      slipsAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [punch, me, tab, slug, slipsPage.loaded, slipsPage.loading]);
  useEffect(() => {
    if (punch || !me || tab !== "profile") return;
    const isFresh =
      profileCache &&
      profileCache.key === profileCacheKey &&
      Date.now() - profileCache.fetchedAt < 5 * 60_000;
    if (!isFresh) {
      void loadProfile(false);
    }
    function onFocus() {
      if (
        !profileCache ||
        profileCache.key !== profileCacheKey ||
        Date.now() - profileCache.fetchedAt >= 5 * 60_000
      ) {
        void loadProfile(false);
      }
    }
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      profileAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [punch, me, tab, slug, profileCacheKey, profileCache]);
  const c = me?.summary,
    today = me?.days.find((d) => d.work_date === me.date),
    todaySessions = (me?.sessions ?? []).filter(
      (s) => s.work_date === me?.date && s.status !== "cancelled",
    ),
    activeSession =
      me?.active_session ??
      todaySessions.find((s) => s.status === "active" && !s.clock_out) ??
      null,
    todayReport = (me?.work_reports ?? []).find((r) => r.work_date === me?.date) ?? null,
    completedTodayHours = sumCompletedSessionHours(todaySessions),
    payableTodaySeconds = sumCompletedPayableSeconds(todaySessions),
    payableTodayHours = sumCompletedPayableHours(todaySessions),
    isHourly = me?.employee.salary_type === "hourly",
    hourlyRate = Number(me?.employee.salary_rate || 0),
    monthlyBreakdown = me
      ? computeMonthlyEarningsBreakdown({
          month: me.summary.month,
          weekOff: me.weekly_off ?? 0,
          emp: me.employee,
          days: me.days,
          policy: me.proration_policy ?? "calendar_days",
          sessions: me.sessions ?? [],
          slips: me.history,
        })
      : null,
    todayDailySummary = me
      ? computeDailyEarningsSummary({
          date: me.date,
          day: today,
          daySessions: todaySessions,
          emp: me.employee,
          weekOff: me.weekly_off ?? 0,
          policy: me.proration_policy ?? "calendar_days",
          monthWorkingDays: me.summary.working,
          monthLength: period(me.summary.month).length,
        })
      : null,
    estimatedTodayEarnings =
      todayDailySummary?.estimated_earnings ??
      (isHourly ? calculateSlotHourlyEarnings(payableTodaySeconds, hourlyRate) : 0),
    historySource = isRangeInsideLoadedMonth
      ? {
          days: me?.days ?? [],
          sessions: me?.sessions ?? [],
          work_reports: me?.work_reports ?? [],
        }
      : rangeCache[rangeKey] ?? { days: [], sessions: [], work_reports: [] },
    activeProfile =
      revealedProfile ??
      (profileCache && profileCache.key === profileCacheKey
        ? profileCache.data
        : null),
    url = "/p/" + slug;
  return (
    <main className="wf wpage">
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!me ? (
        busy ? (
          <p>Opening portal…</p>
        ) : (
          <form
            className="wbox login"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act("login", {
                code: f.get("code"),
                password: f.get("password"),
                invite,
              });
            }}
          >
            <small>{slug.toUpperCase()} · EMPLOYEE PORTAL</small>
            <h1>{invite ? "Activate your login" : "Welcome back"}</h1>
            <label>
              Employee ID or email
              <input name="code" required autoComplete="username" />
            </label>
            <label>
              {invite ? "Create a password (12+ characters)" : "Password"}
              <input
                type="password"
                name="password"
                autoComplete={invite ? "new-password" : "current-password"}
                minLength={12}
                maxLength={128}
                required
              />
            </label>
            <button className="wmain">
              {invite ? "Activate & sign in" : "Sign in"}
            </button>
            <small>
              Need a new login? Ask your organisation owner for a private reset
              link.
            </small>
          </form>
        )
      ) : (
        c && (
          <>
            <div className="wrow">
              {me.logo?.startsWith("https://") && (
                <span
                  className="wlogo"
                  style={{
                    backgroundImage: "url(" + JSON.stringify(me.logo) + ")",
                  }}
                />
              )}
              <h2>{me.name}</h2>
              <button onClick={() => void act("logout")}>Sign out</button>
            </div>
            <section className="wbox">
              <div className="wrow">
                <div className="identity">
                  <h1>{me.employee.full_name}</h1>
                  <small>
                    {me.employee.employee_code} · {me.employee.designation}
                  </small>
                </div>
                {punch ? (
                  <a href={url + "/employee"}>My dashboard</a>
                ) : (
                  <>
                    <span className="wt leave">View only</span>
                    {me.self && <a href={url + "/attendance"}>Open check-in</a>}
                  </>
                )}
              </div>
            </section>
            {punch ? (
              <>
                <section className="wbox">
                  <h2>
                    Today Summary · {me.date} ({me.timezone})
                  </h2>
                  <p>
                    Status:{" "}
                    <b>
                      {today ? labels[today.mark] : "Not marked"}
                    </b>{" "}
                    · Completed slots:{" "}
                    <b>
                      {todaySessions.filter((s) => s.status === "completed").length}
                    </b>{" "}
                    · Actual: <b>{completedTodayHours}h</b> · Payable:{" "}
                    <b>{payableTodayHours}h</b> · Estimated earnings:{" "}
                    <b>{formatMoney(estimatedTodayEarnings, "INR")}</b>
                  </p>
                  <p>
                    {activeSession ? (
                      <>
                        Active Slot {activeSession.session_number}
                        {activeSession.work_topic ? (
                          <>
                            {" "}
                            — <b>{activeSession.work_topic}</b>
                          </>
                        ) : null}{" "}
                        · Started {clock(activeSession.clock_in, me.timezone)} ·{" "}
                        <WorkingTimer
                          clockIn={activeSession.clock_in}
                          scheduledEndAt={activeSession.scheduled_end_at}
                          autoCheckoutAt={activeSession.auto_checkout_at}
                          timezone={me.timezone}
                        />
                      </>
                    ) : (
                      <>
                        First check-in {clock(today?.clock_in, me.timezone)} · Latest checkout{" "}
                        {clock(today?.clock_out, me.timezone)}
                      </>
                    )}
                  </p>
                  {todaySessions
                    .filter((s) => s.status === "completed")
                    .map((s) => {
                      const paySec = sessionPayableSeconds(s);
                      const slotPay = isHourly
                        ? calculateSlotHourlyEarnings(paySec, hourlyRate)
                        : null;
                      return (
                        <div key={s.id} className="wrow">
                          <small>
                            Slot {s.session_number}
                            {s.work_topic ? ` — ${s.work_topic}` : ""} (
                            {clock(s.clock_in, me.timezone)} –{" "}
                            {clock(s.clock_out, me.timezone)}
                            {s.checkout_method === "auto" ? ", auto" : ""})
                          </small>
                          <small>
                            {Math.round(paySec / 60)}m payable
                            {slotPay !== null
                              ? ` · ${formatMoney(slotPay, "INR")}`
                              : ""}
                          </small>
                        </div>
                      );
                    })}
                  {activeSession ? (
                    <button
                      disabled={busy}
                      className="wmain"
                      onClick={() =>
                        void act("out", { session_id: activeSession.id })
                      }
                    >
                      Check out
                    </button>
                  ) : !me.self ? (
                    <p>
                      Attendance is managed by your organisation. You can view your
                      attendance and submit your daily work report.
                    </p>
                  ) : me.attendance_mode === "multiple" ||
                    (todaySessions.length === 0 &&
                      (!today || today.mark === "pending")) ? (
                    <form
                      className="wrow"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const trimmed = topic.trim();
                        if (
                          me.slot_based_enabled &&
                          me.require_work_topic &&
                          !trimmed
                        ) {
                          setError(
                            "Please enter your Class Topic / Planned Work before checking in.",
                          );
                          return;
                        }
                        void act("in", trimmed ? { work_topic: trimmed } : {});
                      }}
                    >
                      {me.slot_based_enabled && me.require_work_topic && (
                        <input
                          type="text"
                          aria-label="Class Topic / Planned Work"
                          placeholder="Class Topic / Planned Work (e.g. Physics — Laws of Motion)"
                          value={topic}
                          maxLength={240}
                          onChange={(e) => setTopic(e.target.value)}
                        />
                      )}
                      <button disabled={busy} className="wmain" type="submit">
                        {me.slot_based_enabled && me.require_work_topic
                          ? todaySessions.length > 0
                            ? "Start next slot"
                            : "Submit & Check In"
                          : todaySessions.length > 0
                            ? "Start new session"
                            : "Check in"}
                      </button>
                    </form>
                  ) : today && today.mark !== "pending" ? (
                    <p>HR recorded {labels[today.mark]}</p>
                  ) : (
                    <p>Awaiting HR review</p>
                  )}
                </section>
                {me.work_reports_enabled !== false && (
                  <section className="wbox">
                    <div className="wrow">
                      <h2>Daily Work Report ({me.date})</h2>
                      {todayReport && (
                        <small>
                          Updated {clock(todayReport.updated_at, me.timezone)}
                        </small>
                      )}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const trimmed = reportText.trim();
                        if (!trimmed) {
                          setError("Please enter your daily work report before saving.");
                          return;
                        }
                        void act("report", { date: me.date, content: trimmed });
                      }}
                    >
                      <textarea
                        rows={4}
                        maxLength={4000}
                        aria-label="Daily Work Report"
                        placeholder="Describe what you worked on today, topics taught, tasks completed, or remarks…"
                        value={reportText}
                        onChange={(e) => {
                          setReportText(e.target.value);
                          setReportDirty(true);
                        }}
                        style={{ width: "100%", padding: "8px", marginBottom: "8px" }}
                      />
                      <div className="wrow">
                        <small>{reportText.length}/4000 characters</small>
                        <button
                          disabled={busy || (!reportDirty && Boolean(todayReport))}
                          className="wmain"
                          type="submit"
                        >
                          Save Work Report
                        </button>
                      </div>
                    </form>
                  </section>
                )}
              </>
            ) : (
              <>
                <nav className="wrow" aria-label="Employee dashboard sections">
                  {(
                    [
                      ["overview", "Overview"],
                      ["attendance", "Attendance"],
                      ["reports", "Work Reports"],
                      ["earnings", "Earnings"],
                      ["slips", "Salary Slips"],
                      ["profile", "My Profile"],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className={tab === k ? "wmain" : ""}
                      aria-current={tab === k ? "page" : undefined}
                      onClick={() => setTab(k)}
                    >
                      {label}
                    </button>
                  ))}
                </nav>

                {tab === "overview" && (
                  <>
                    <div className="wcolumns">
                      <section className="wbox">
                        <h2>
                          Today · {me.date} ({me.timezone})
                        </h2>
                        <p>
                          Status:{" "}
                          <b>{today ? labels[today.mark] : "Not marked"}</b> ·
                          Completed slots:{" "}
                          <b>
                            {
                              todaySessions.filter(
                                (s) => s.status === "completed",
                              ).length
                            }
                          </b>
                        </p>
                        <p>
                          Actual duration: <b>{completedTodayHours}h</b> ·
                          Payable duration: <b>{payableTodayHours}h</b>
                        </p>
                        <p>
                          Today&apos;s estimated earnings:{" "}
                          <b>{formatMoney(estimatedTodayEarnings, "INR")}</b>
                        </p>
                        <small>
                          {me.employee.employee_code} ·{" "}
                          {me.employee.designation || "Employee"}
                          {me.employee.department
                            ? ` · ${me.employee.department}`
                            : ""}
                        </small>
                        {me.self && (
                          <div className="wrow">
                            <a href={url + "/attendance"}>
                              Open Check-in &amp; Slots
                            </a>
                          </div>
                        )}
                      </section>
                      {monthlyBreakdown && (
                        <section className="wbox">
                          <h2>Monthly Summary ({c.month})</h2>
                          <p>
                            Monthly estimated earnings:{" "}
                            <b>
                              {formatMoney(
                                monthlyBreakdown.estimated_monthly_earnings,
                                "INR",
                              )}
                            </b>
                          </p>
                          <p>
                            Approved salary:{" "}
                            <b>
                              {monthlyBreakdown.approved_salary === null
                                ? c.blocked
                                : formatMoney(
                                    monthlyBreakdown.approved_salary,
                                    "INR",
                                  )}
                            </b>{" "}
                            · Paid:{" "}
                            <b>
                              {formatMoney(monthlyBreakdown.paid_salary, "INR")}
                            </b>{" "}
                            · Outstanding:{" "}
                            <b>
                              {formatMoney(
                                monthlyBreakdown.outstanding_salary,
                                "INR",
                              )}
                            </b>
                          </p>
                          <p>
                            Working days: <b>{monthlyBreakdown.working}</b> ·
                            Present: <b>{monthlyBreakdown.present}</b> · Absent:{" "}
                            <b>{monthlyBreakdown.absent}</b> · Weekly offs:{" "}
                            <b>{monthlyBreakdown.weekly_offs}</b> · Leaves:{" "}
                            <b>{monthlyBreakdown.leave_days}</b>
                          </p>
                          <small>
                            Estimated earnings are provisional until payroll is
                            approved by your organisation.
                          </small>
                        </section>
                      )}
                    </div>
                  </>
                )}

                {tab === "attendance" && (
                  <>
                    <section className="wbox">
                      <div className="wrow">
                        <h2>My attendance</h2>
                        <input
                          type="month"
                          aria-label="Attendance month"
                          max={me.date.slice(0, 7)}
                          value={c.month}
                          onChange={(e) => {
                            if (e.target.value) void load(e.target.value);
                          }}
                        />
                      </div>
                      <div className="wcal">
                        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((s) => (
                          <small key={s}>{s}</small>
                        ))}
                        {c.calendar.map((key, i) => (
                          <span
                            key={i}
                            title={key}
                            className={key}
                            style={
                              i === 0
                                ? {
                                    gridColumnStart:
                                      new Date(c.month + "-01").getUTCDay() + 1,
                                  }
                                : {}
                            }
                          >
                            {i + 1}
                          </span>
                        ))}
                      </div>
                      <div className="wrow">
                        {Object.entries(labels).map(([k, l]) => (
                          <span key={k} className={"wt " + k}>
                            {l} · {c.calendar.filter((x) => x === k).length}
                          </span>
                        ))}
                      </div>
                    </section>
                    <section className="wbox">
                      <div className="wrow">
                        <h2>Attendance History</h2>
                        {(
                          [
                            ["today", "Today"],
                            ["yesterday", "Yesterday"],
                            ["this_week", "This Week"],
                            ["this_month", "This Month"],
                            ["last_month", "Last Month"],
                            ["custom", "Custom"],
                          ] as const
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            className={preset === k ? "wmain" : ""}
                            onClick={() => setPreset(k)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {preset === "custom" && (
                        <div className="wrow">
                          <input
                            type="date"
                            aria-label="From date"
                            value={customFrom}
                            max={me.date}
                            onChange={(e) => setCustomFrom(e.target.value)}
                          />
                          <input
                            type="date"
                            aria-label="To date"
                            value={customTo}
                            max={me.date}
                            onChange={(e) => setCustomTo(e.target.value)}
                          />
                        </div>
                      )}
                      {rangeBusy && <p>Loading history…</p>}
                      {!rangeBusy &&
                        enumerateDatesDesc(
                          activeRange.from,
                          activeRange.to,
                        ).map((dt) => {
                          const dayRow = historySource.days.find(
                            (x) => x.work_date === dt,
                          );
                          const dSess = historySource.sessions.filter(
                            (s) =>
                              s.work_date === dt && s.status !== "cancelled",
                          );
                          const dRep = historySource.work_reports.find(
                            (r) => r.work_date === dt,
                          );
                          const daily = computeDailyEarningsSummary({
                            date: dt,
                            day: dayRow,
                            daySessions: dSess,
                            emp: me.employee,
                            weekOff: me.weekly_off ?? 0,
                            policy: me.proration_policy ?? "calendar_days",
                            monthWorkingDays: c.working,
                            monthLength: period(c.month).length,
                          });
                          const isOpen = expandedDate === dt;
                          return (
                            <div key={dt} className="wbox">
                              <div className="wrow">
                                <b>{dt}</b>
                                <span className={"wt " + daily.status}>
                                  {labels[
                                    daily.status as keyof typeof labels
                                  ] ?? daily.status}
                                </span>
                                <small>{daily.completed_slots} slots</small>
                                <small>{daily.actual_hours}h actual</small>
                                <small>{daily.payable_hours}h payable</small>
                                <small>
                                  {dRep ? "Report saved" : "No report"}
                                </small>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedDate(isOpen ? null : dt)
                                  }
                                >
                                  {isOpen ? "Hide" : "Details"}
                                </button>
                              </div>
                              {isOpen && (
                                <div>
                                  {dSess.length === 0 ? (
                                    <small>No recorded slots.</small>
                                  ) : (
                                    dSess.map((s) => {
                                      const pSec = sessionPayableSeconds(s);
                                      return (
                                        <div key={s.id} className="wrow">
                                          <small>
                                            Slot {s.session_number}
                                            {s.work_topic
                                              ? ` — ${s.work_topic}`
                                              : ""}{" "}
                                            ({clock(s.clock_in, me.timezone)} –{" "}
                                            {s.clock_out
                                              ? clock(s.clock_out, me.timezone)
                                              : "active"}
                                            {s.checkout_method
                                              ? `, ${s.checkout_method}`
                                              : ""}
                                            )
                                          </small>
                                          <small>
                                            {Math.round(pSec / 60)}m payable
                                            {isHourly
                                              ? ` · ${formatMoney(calculateSlotHourlyEarnings(pSec, hourlyRate), "INR")}`
                                              : ""}
                                          </small>
                                        </div>
                                      );
                                    })
                                  )}
                                  {dRep && (
                                    <p>
                                      <small>
                                        <b>Work report:</b> {dRep.content}
                                      </small>
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                    </section>
                  </>
                )}

                {tab === "reports" && (
                  <>
                    {me.work_reports_enabled !== false ? (
                      <section className="wbox">
                        <div className="wrow">
                          <h2>Daily Work Report ({me.date})</h2>
                          {todayReport && (
                            <small>
                              Updated{" "}
                              {clock(todayReport.updated_at, me.timezone)}
                            </small>
                          )}
                        </div>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const trimmed = reportText.trim();
                            if (!trimmed) {
                              setError(
                                "Please enter your daily work report before saving.",
                              );
                              return;
                            }
                            void act("report", {
                              date: me.date,
                              content: trimmed,
                            });
                          }}
                        >
                          <textarea
                            rows={4}
                            maxLength={4000}
                            aria-label="Daily Work Report"
                            placeholder="Describe what you worked on today, topics taught, tasks completed, or remarks…"
                            value={reportText}
                            onChange={(e) => {
                              setReportText(e.target.value);
                              setReportDirty(true);
                            }}
                            style={{
                              width: "100%",
                              padding: "8px",
                              marginBottom: "8px",
                            }}
                          />
                          <div className="wrow">
                            <small>{reportText.length}/4000 characters</small>
                            <button
                              disabled={
                                busy || (!reportDirty && Boolean(todayReport))
                              }
                              className="wmain"
                              type="submit"
                            >
                              Save Work Report
                            </button>
                          </div>
                        </form>
                      </section>
                    ) : (
                      <section className="wbox">
                        <p>
                          Daily work reports are disabled by your organisation.
                        </p>
                      </section>
                    )}

                    <section className="wbox">
                      <div className="wrow">
                        <h2>Work Reports &amp; Slot Topics History</h2>
                        {(
                          [
                            ["today", "Today"],
                            ["yesterday", "Yesterday"],
                            ["this_week", "This Week"],
                            ["this_month", "This Month"],
                            ["last_month", "Last Month"],
                            ["custom", "Custom"],
                          ] as const
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            className={preset === k ? "wmain" : ""}
                            onClick={() => setPreset(k)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {preset === "custom" && (
                        <div className="wrow">
                          <input
                            type="date"
                            aria-label="From date"
                            value={customFrom}
                            max={me.date}
                            onChange={(e) => setCustomFrom(e.target.value)}
                          />
                          <input
                            type="date"
                            aria-label="To date"
                            value={customTo}
                            max={me.date}
                            onChange={(e) => setCustomTo(e.target.value)}
                          />
                        </div>
                      )}
                      {rangeBusy && <p>Loading reports…</p>}
                      {!rangeBusy &&
                        enumerateDatesDesc(
                          activeRange.from,
                          activeRange.to,
                        ).map((dt) => {
                          const dRep = historySource.work_reports.find(
                            (r) => r.work_date === dt,
                          );
                          const dTopics = historySource.sessions.filter(
                            (s) =>
                              s.work_date === dt &&
                              s.status !== "cancelled" &&
                              Boolean(s.work_topic),
                          );
                          if (!dRep && dTopics.length === 0) return null;
                          return (
                            <div key={dt} className="wbox">
                              <div className="wrow">
                                <b>{dt}</b>
                                <small>{dTopics.length} slot topics</small>
                              </div>
                              {dTopics.length > 0 && (
                                <div>
                                  <small>
                                    <b>Slot teaching / work topics:</b>
                                  </small>
                                  {dTopics.map((s) => (
                                    <div key={s.id} className="wrow">
                                      <small>
                                        Slot {s.session_number}:{" "}
                                        {s.work_topic}
                                      </small>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {dRep && (
                                <p>
                                  <small>
                                    <b>Daily work report:</b> {dRep.content}
                                  </small>
                                </p>
                              )}
                            </div>
                          );
                        })}
                    </section>
                  </>
                )}

                {tab === "earnings" && (
                  <>
                    {monthlyBreakdown && (
                      <section className="wbox">
                        <h2>Monthly Earnings Dashboard ({c.month})</h2>
                        <small>
                          Rate · {c.type.replaceAll("_", " ")} (Estimated vs
                          Approved vs Paid)
                        </small>
                        <h1>{formatMoney(c.rate, "INR")}</h1>
                        <p>
                          Completed slots:{" "}
                          <b>{monthlyBreakdown.completed_slots}</b> · Actual:{" "}
                          <b>{monthlyBreakdown.actual_hours}h</b> · Payable:{" "}
                          <b>{monthlyBreakdown.payable_hours}h</b>
                        </p>
                        <p>
                          Estimated monthly earnings:{" "}
                          <b>
                            {formatMoney(
                              monthlyBreakdown.estimated_monthly_earnings,
                              "INR",
                            )}
                          </b>
                        </p>
                        <p>
                          Approved salary:{" "}
                          <b>
                            {monthlyBreakdown.approved_salary === null
                              ? c.blocked
                              : formatMoney(
                                  monthlyBreakdown.approved_salary,
                                  "INR",
                                )}
                          </b>{" "}
                          · Paid:{" "}
                          <b>
                            {formatMoney(monthlyBreakdown.paid_salary, "INR")}
                          </b>{" "}
                          · Outstanding:{" "}
                          <b>
                            {formatMoney(
                              monthlyBreakdown.outstanding_salary,
                              "INR",
                            )}
                          </b>
                        </p>
                        <small>
                          Estimated earnings are provisional until payroll is
                          approved and finalized.
                        </small>
                      </section>
                    )}
                    <section className="wbox">
                      <div className="wrow">
                        <h2>Daily Earnings Breakdown</h2>
                        {(
                          [
                            ["today", "Today"],
                            ["yesterday", "Yesterday"],
                            ["this_week", "This Week"],
                            ["this_month", "This Month"],
                            ["last_month", "Last Month"],
                            ["custom", "Custom"],
                          ] as const
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            className={preset === k ? "wmain" : ""}
                            onClick={() => setPreset(k)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {preset === "custom" && (
                        <div className="wrow">
                          <input
                            type="date"
                            aria-label="From date"
                            value={customFrom}
                            max={me.date}
                            onChange={(e) => setCustomFrom(e.target.value)}
                          />
                          <input
                            type="date"
                            aria-label="To date"
                            value={customTo}
                            max={me.date}
                            onChange={(e) => setCustomTo(e.target.value)}
                          />
                        </div>
                      )}
                      {rangeBusy && <p>Loading earnings…</p>}
                      {!rangeBusy &&
                        enumerateDatesDesc(
                          activeRange.from,
                          activeRange.to,
                        ).map((dt) => {
                          const dayRow = historySource.days.find(
                            (x) => x.work_date === dt,
                          );
                          const dSess = historySource.sessions.filter(
                            (s) =>
                              s.work_date === dt && s.status !== "cancelled",
                          );
                          const daily = computeDailyEarningsSummary({
                            date: dt,
                            day: dayRow,
                            daySessions: dSess,
                            emp: me.employee,
                            weekOff: me.weekly_off ?? 0,
                            policy: me.proration_policy ?? "calendar_days",
                            monthWorkingDays: c.working,
                            monthLength: period(c.month).length,
                          });
                          return (
                            <div key={dt} className="wrow person">
                              <b>{dt}</b>
                              <small>
                                {daily.completed_slots} slots ·{" "}
                                {daily.payable_hours}h payable
                              </small>
                              <b>
                                Est.{" "}
                                {formatMoney(daily.estimated_earnings, "INR")}
                              </b>
                            </div>
                          );
                        })}
                    </section>
                  </>
                )}

                {tab === "slips" && (
                  <section className="wbox">
                    <div className="wrow">
                      <h2>My Salary Slips</h2>
                      <small>Issued &amp; paid salary slips</small>
                    </div>
                    {slipsPage.loading && !slipsPage.loaded && (
                      <p>Loading salary slips…</p>
                    )}
                    {slipsPage.loaded && slipsPage.items.length === 0 && (
                      <p>No issued salary slips.</p>
                    )}
                    {slipsPage.items.map((h) => (
                      <div key={h.id} className="wrow person">
                        <div>
                          <b>
                            {h.pay_month} / {h.pay_year} · {h.slip_number}
                          </b>
                          <div>
                            <small>
                              {h.issue_date ? `Issued ${h.issue_date}` : ""}
                              {h.payment_date
                                ? ` · Paid ${h.payment_date}`
                                : ""}
                            </small>
                          </div>
                        </div>
                        <span>
                          {formatMoney(Number(h.net_pay), "INR")} ·{" "}
                          {h.status === "paid" ? "Paid" : "Issued"}
                        </span>
                        <button
                          disabled={busy}
                          onClick={() => void act("pdf", { id: h.id })}
                        >
                          Download PDF
                        </button>
                      </div>
                    ))}
                    {slipsPage.hasMore && (
                      <div className="wrow">
                        <button
                          type="button"
                          disabled={slipsPage.loading}
                          onClick={() =>
                            void loadSlips(slipsPage.items.length, true)
                          }
                        >
                          {slipsPage.loading ? "Loading…" : "Load more"}
                        </button>
                      </div>
                    )}
                  </section>
                )}

                {tab === "profile" && (
                  <section className="wbox">
                    <div className="wrow">
                      <h2>My Profile (Read-only)</h2>
                      <button
                        type="button"
                        disabled={profileBusy}
                        onClick={() => {
                          if (revealedProfile) {
                            setRevealedProfile(null);
                          } else {
                            void loadProfile(true);
                          }
                        }}
                      >
                        {profileBusy
                          ? "Loading…"
                          : revealedProfile
                            ? "Hide sensitive details"
                            : "Show sensitive details"}
                      </button>
                    </div>
                    {!activeProfile ? (
                      <p>Loading profile…</p>
                    ) : (
                      <div className="wcolumns">
                        <div className="wbox">
                          <h3>Personal &amp; Communication</h3>
                          <p>
                            Name: <b>{activeProfile.full_name}</b>
                          </p>
                          <p>
                            Email: <b>{activeProfile.email || "—"}</b>
                          </p>
                          <p>
                            Phone: <b>{activeProfile.phone || "—"}</b>
                          </p>
                          <p>
                            WhatsApp:{" "}
                            <b>
                              {activeProfile.whatsapp_number
                                ? `${activeProfile.whatsapp_country_code ?? "+91"} ${activeProfile.whatsapp_number}`
                                : "—"}
                            </b>
                          </p>
                          <p>
                            WhatsApp consent:{" "}
                            <b>
                              {activeProfile.whatsapp_consent ? "Yes" : "No"}
                            </b>{" "}
                            · Verified:{" "}
                            <b>
                              {activeProfile.whatsapp_verified ? "Yes" : "No"}
                            </b>
                          </p>
                        </div>
                        <div className="wbox">
                          <h3>Employment &amp; Salary</h3>
                          <p>
                            Employee ID: <b>{activeProfile.employee_code}</b>
                          </p>
                          <p>
                            Designation:{" "}
                            <b>{activeProfile.designation || "—"}</b>
                          </p>
                          <p>
                            Department:{" "}
                            <b>{activeProfile.department || "—"}</b>
                          </p>
                          <p>
                            Joining date:{" "}
                            <b>{activeProfile.joining_date || "—"}</b>
                          </p>
                          <p>
                            Employment type:{" "}
                            <b>
                              {activeProfile.employment_type.replaceAll(
                                "_",
                                " ",
                              )}
                            </b>{" "}
                            · Status: <b>{activeProfile.status}</b>
                          </p>
                          <p>
                            Salary type:{" "}
                            <b>
                              {activeProfile.salary_type.replaceAll("_", " ")}
                            </b>{" "}
                            · Rate:{" "}
                            <b>
                              {formatMoney(
                                Number(
                                  activeProfile.salary_rate ||
                                    activeProfile.basic_salary ||
                                    0,
                                ),
                                "INR",
                              )}
                            </b>
                          </p>
                          <p>
                            Payment method:{" "}
                            <b>
                              {activeProfile.payment_method.replaceAll(
                                "_",
                                " ",
                              )}
                            </b>
                          </p>
                        </div>
                        <div className="wbox">
                          <h3>Banking &amp; Statutory</h3>
                          <p>
                            Bank:{" "}
                            <b>{activeProfile.bank_details?.bank_name || "—"}</b>
                          </p>
                          <p>
                            Account holder:{" "}
                            <b>
                              {activeProfile.bank_details?.account_holder ||
                                "—"}
                            </b>
                          </p>
                          <p>
                            Account number:{" "}
                            <b>
                              {activeProfile.bank_details?.account_number ||
                                "—"}
                            </b>
                          </p>
                          <p>
                            IFSC:{" "}
                            <b>{activeProfile.bank_details?.ifsc_code || "—"}</b>
                          </p>
                          <p>
                            UPI ID: <b>{activeProfile.upi_id || "—"}</b>
                          </p>
                          <p>
                            PAN: <b>{activeProfile.pan || "—"}</b> · UAN:{" "}
                            <b>{activeProfile.uan || "—"}</b>
                          </p>
                        </div>
                      </div>
                    )}
                  </section>
                )}
              </>
            )}
          </>
        )
      )}
    </main>
  );
}
