"use client";
import { useEffect, useState, useRef, type FormEvent } from "react";
import type { Day, Member, monthSummary, Pay } from "@/lib/workforce/month";
import { labels } from "@/lib/workforce/month";
import { formatMoney } from "@/lib/billing/calculations";
import "./workforce.css";

export async function workforce<T>(
  op: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const r = await fetch("/api/workforce", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, op }),
    cache: "no-store",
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
  weekly_off: number;
  revision: number;
};
type Register = {
  staff: Member[];
  days: Day[];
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
}: {
  slug?: string;
  mode: "attendance" | "portal";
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
    [tick, setTick] = useState(0);
  useEffect(() => {
    let current = true;
    workforce<Settings>("settings", { slug })
      .then((x) => {
        if (current) {
          setCfg(x);
          setDate((v) => v || x.today);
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
                acc = reg?.access.find((x) => x.employee_id === m.id);
              return (
                <div key={m.id} className="wrow person">
                  <span className="avatar">{short(m.full_name)}</span>
                  <div className="identity">
                    <b>{m.full_name}</b>
                    <small>
                      {m.employee_code} · {m.designation}
                    </small>
                    {saved?.clock_in && (
                      <small>
                        {clock(saved.clock_in, cfg.timezone)} –{" "}
                        {clock(saved.clock_out, cfg.timezone)}
                      </small>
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
        </>
      )}
    </div>
  );
}
type Mine = {
  name: string;
  logo: string | null;
  employee: Pay;
  timezone: string;
  date: string;
  days: Day[];
  self: boolean;
  summary: ReturnType<typeof monthSummary>;
  history: {
    id: string;
    slip_number: string;
    pay_month: number;
    pay_year: number;
    net_pay: number;
    status: string;
  }[];
};
export function Personal({ slug, punch }: { slug: string; punch: boolean }) {
  const [me, setMe] = useState<Mine>(),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [invite, setInvite] = useState(""),
    seq = useRef(0);
  async function load(month?: string) {
    const n = ++seq.current;
    try {
      const data = await workforce<Mine>("me", { slug, month });
      if (n === seq.current) {
        setMe(data);
        setError("");
      }
    } catch {
      if (n === seq.current) setMe(undefined);
    } finally {
      if (n === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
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
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
    // Reinitialize only when the tenant changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  async function act(op: string, data: Record<string, unknown> = {}) {
    setError("");
    setBusy(true);
    try {
      await workforce(op, { slug, ...data });
      if (op === "logout") {
        seq.current++;
        setMe(undefined);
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
  const c = me?.summary,
    today = me?.days.find((d) => d.work_date === me.date),
    url = "/p/" + slug;
  return (
    <main className="wf wpage">
      {error && <p role="alert">{error}</p>}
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
              <section className="wbox">
                <h2>
                  {me.date} · {me.timezone}
                </h2>
                <p>
                  Check in {clock(today?.clock_in, me.timezone)} · Check out{" "}
                  {clock(today?.clock_out, me.timezone)}
                </p>
                {!me.self ? (
                  <p>HR manages attendance for this organisation.</p>
                ) : today && today.mark !== "pending" ? (
                  <p>HR recorded {labels[today.mark]}</p>
                ) : today?.clock_out ? (
                  <p>Awaiting HR review</p>
                ) : (
                  <button
                    disabled={busy}
                    className="wmain"
                    onClick={() => void act(today ? "out" : "in")}
                  >
                    {today ? "Check out" : "Check in"}
                  </button>
                )}
              </section>
            ) : (
              <>
                <div className="wcolumns">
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
                    <h2>Salary details</h2>
                    <small>Rate · {c.type.replaceAll("_", " ")}</small>
                    <h1>{formatMoney(c.rate, "INR")}</h1>
                    <p>Paid units · {c.paid} days</p>
                    <p>
                      Hours · {c.hours} · Sessions · {c.sessions}
                    </p>
                    <small>Estimated base before adjustments</small>
                    <b>
                      {c.base === null ? c.blocked : formatMoney(c.base, "INR")}
                    </b>
                  </section>
                </div>
                <section className="wbox">
                  <h2>My salary slips</h2>
                  {!me.history.length && <p>No issued salary slips.</p>}
                  {me.history.map((h) => (
                    <div key={h.id} className="wrow person">
                      <b>
                        {h.pay_month} / {h.pay_year} · {h.slip_number}
                      </b>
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
                </section>
              </>
            )}
          </>
        )
      )}
    </main>
  );
}
