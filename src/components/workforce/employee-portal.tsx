"use client";
import { memo, useEffect, useState, useRef } from "react";
import type {
  DateRangePreset,
  Day,
  EmployeeProfileData,
  Pay,
  WorkingSession,
  WorkReport,
} from "@/lib/workforce/month";
import {
  calculateSlotHourlyEarnings,
  computeDatePaymentStatus,
  computeDailyEarningsSummary,
  computeDayReportStatus,
  computeMonthlyEarningsBreakdown,
  enumerateDatesDesc,
  isDateLockedBySlip,
  labels,
  monthSummary,
  period,
  resolveDateRangePreset,
  resolveEffectiveDayStatus,
  sessionActualSeconds,
  sessionPayableSeconds,
  sumCompletedPayableHours,
  sumCompletedPayableSeconds,
  sumCompletedSessionHours,
} from "@/lib/workforce/month";
import type { MonthlyProrationPolicy } from "@/lib/billing/types";
import { formatMoney } from "@/lib/billing/calculations";
import {
  clock,
  errorText,
  short,
  workforce,
} from "@/components/workforce/workforce";
import "@/components/workforce/employee-today.css";
import "@/components/workforce/employee-sections.css";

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
  const inGrace =
    schedMs !== null && nowMs >= schedMs && (autoMs === null || nowMs < autoMs);
  const expired = autoMs !== null && nowMs >= autoMs;
  const scheduledSeconds =
    schedMs !== null ? Math.max(0, (schedMs - startMs) / 1000) : 0;
  const progress =
    scheduledSeconds > 0 ? Math.min(1, elapsed / scheduledSeconds) : 0;
  const circumference = 2 * Math.PI * 54;
  const slotMinutes = scheduledSeconds
    ? Math.round(scheduledSeconds / 60)
    : null;
  const graceMinutes =
    schedMs !== null && autoMs !== null && autoMs > schedMs
      ? Math.round((autoMs - schedMs) / 60000)
      : 0;
  return (
    <div className="emp-timer-wrap" aria-live="off">
      <div className="emp-timer">
        <svg
          className="emp-timer-ring"
          viewBox="0 0 128 128"
          role="img"
          aria-label="Active slot elapsed time"
        >
          <circle className="emp-timer-track" cx="64" cy="64" r="54" />
          <circle
            className="emp-timer-progress"
            cx="64"
            cy="64"
            r="54"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - progress)}
          />
        </svg>
        <div className="emp-timer-readout">
          <b>{formatDurationSeconds(elapsed)}</b>
          <small>
            {slotMinutes ? `of ${slotMinutes} minutes` : "elapsed"}
          </small>
        </div>
      </div>
      <div className="emp-timer-detail">
        {schedMs !== null && nowMs < schedMs && (
          <div>
            Remaining{" "}
            <b className="emp-tabular">
              {formatDurationSeconds((schedMs - nowMs) / 1000)}
            </b>{" "}
            · ends {clock(scheduledEndAt, timezone)}
          </div>
        )}
        {inGrace && autoMs !== null && (
          <div>
            <b>Your working slot is complete. Please check out.</b>
            <br />
            Unpaid grace left{" "}
            <b className="emp-tabular">
              {formatDurationSeconds((autoMs - nowMs) / 1000)}
            </b>{" "}
            · auto-checkout at {clock(autoCheckoutAt, timezone)}
          </div>
        )}
        {expired && (
          <div>
            <b>Slot expired locally at {clock(autoCheckoutAt, timezone)}</b>
            <br />
            Finalizes on next sync or action.
          </div>
        )}
        {graceMinutes > 0 && autoCheckoutAt && (
          <div className="emp-timer-grace">
            +{graceMinutes} min unpaid grace period (auto-checkout at{" "}
            {clock(autoCheckoutAt, timezone)})
          </div>
        )}
      </div>
    </div>
  );
}
const IsolatedWorkingTimer = memo(WorkingTimer);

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
type EmployeeDashboardTab = "today" | "attendance" | "salary" | "profile";
function plainStatusLabel(status: string): string {
  if (status === "active") return "Active / Checked In";
  if (status === "incomplete") return "Incomplete";
  if (status in labels) return labels[status as keyof typeof labels];
  if (status === "missing") return "Not marked";
  if (status === "before") return "Before joining";
  if (status === "future") return "Upcoming";
  return "Not marked";
}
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
    [salaryPreset, setSalaryPreset] = useState<
      "this_month" | "last_month" | "custom"
    >("this_month"),
    [salaryCustomFrom, setSalaryCustomFrom] = useState(""),
    [salaryCustomTo, setSalaryCustomTo] = useState(""),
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
    [tab, setTab] = useState<EmployeeDashboardTab>("today"),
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
    [slotReportDrafts, setSlotReportDrafts] = useState<Record<string, string>>(
      {},
    ),
    [editingSlotId, setEditingSlotId] = useState<string | null>(null),
    [savingSlotId, setSavingSlotId] = useState<string | null>(null),
    rangeAbortRef = useRef<AbortController | null>(null),
    slipsAbortRef = useRef<AbortController | null>(null),
    profileAbortRef = useRef<AbortController | null>(null),
    tabScrollRef = useRef<Record<EmployeeDashboardTab, number>>({
      today: 0,
      attendance: 0,
      salary: 0,
      profile: 0,
    }),
    seq = useRef(0);
  void punch;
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
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  useEffect(() => {
    setTab("today");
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
        setTab("today");
        return;
      }
      if (op === "report" && res.report && me) {
        const savedRep = res.report;
        setMe((prev) => {
          if (!prev) return prev;
          const prevReps = prev.work_reports ?? [];
          const exists = prevReps.some(
            (r) => r.work_date === savedRep.work_date,
          );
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
            ? prevSessions.map((s) =>
                s.id === nextSession.id ? nextSession : s,
              )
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
  const activePreset = tab === "salary" ? salaryPreset : preset;
  const activeRange =
    me && activePreset !== "custom"
      ? resolveDateRangePreset(activePreset, me.date)
      : tab === "salary"
        ? { from: salaryCustomFrom, to: salaryCustomTo }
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
  async function handleSaveSlotReport(sessionId: string) {
    if (!me || savingSlotId) return;
    const existing = (me.sessions ?? []).find((s) => s.id === sessionId);
    const content = (
      slotReportDrafts[sessionId] ??
      existing?.work_report ??
      ""
    ).trim();
    if (!content) {
      setError("Please enter what work was done in this slot before saving.");
      return;
    }
    setSavingSlotId(sessionId);
    setError("");
    setNotice("");
    try {
      const res = await workforce<{ session?: WorkingSession }>(
        "slot_report",
        { slug, session_id: sessionId, content },
      );
      if (res.session) {
        const updated = res.session;
        setMe((prev) =>
          prev
            ? {
                ...prev,
                sessions: (prev.sessions ?? []).map((s) =>
                  s.id === updated.id ? { ...s, ...updated } : s,
                ),
                active_session:
                  prev.active_session?.id === updated.id
                    ? { ...prev.active_session, ...updated }
                    : prev.active_session,
              }
            : prev,
        );
        setRangeCache((prev) => {
          const next: typeof prev = {};
          for (const [k, entry] of Object.entries(prev)) {
            next[k] = {
              ...entry,
              sessions: entry.sessions.map((s) =>
                s.id === updated.id ? { ...s, ...updated } : s,
              ),
            };
          }
          return next;
        });
      }
      setEditingSlotId(null);
      setNotice("Slot work report saved");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSavingSlotId(null);
    }
  }
  useEffect(() => {
    if (!me || tab !== "salary" || slipsPage.loaded || slipsPage.loading) {
      return;
    }
    void loadSlips(0, false);
    return () => {
      slipsAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, tab, slug, slipsPage.loaded, slipsPage.loading]);
  useEffect(() => {
    if (!me || tab !== "profile") return;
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
  }, [me, tab, slug, profileCacheKey, profileCache]);
  const c = me?.summary,
    today = me?.days.find((d) => d.work_date === me.date),
    todaySessions = (me?.sessions ?? []).filter(
      (s) => s.work_date === me?.date && s.status !== "cancelled",
    ),
    activeSession =
      me?.active_session ??
      todaySessions.find((s) => s.status === "active" && !s.clock_out) ??
      null,
    todayReport =
      (me?.work_reports ?? []).find((r) => r.work_date === me?.date) ?? null,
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
      (isHourly
        ? calculateSlotHourlyEarnings(payableTodaySeconds, hourlyRate)
        : 0),
    historySource = isRangeInsideLoadedMonth
      ? {
          days: me?.days ?? [],
          sessions: me?.sessions ?? [],
          work_reports: me?.work_reports ?? [],
        }
      : (rangeCache[rangeKey] ?? { days: [], sessions: [], work_reports: [] }),
    activeProfile =
      revealedProfile ??
      (profileCache && profileCache.key === profileCacheKey
        ? profileCache.data
        : null),
    joinDate = me?.employee.joining_date ?? null,
    showSlots = Boolean(
      me &&
      (me.slot_based_enabled ||
        me.employee.salary_type === "hourly" ||
        me.employee.salary_type === "per_session" ||
        (me.sessions ?? []).length > 0),
    ),
    lockedSlipForDate = (dateStr: string) => {
      const pool = [...(me?.history ?? []), ...slipsPage.items];
      return isDateLockedBySlip(dateStr, pool);
    },
    switchTab = (next: EmployeeDashboardTab) => {
      tabScrollRef.current[tab] =
        typeof window !== "undefined" ? window.scrollY : 0;
      setTab(next);
      if (typeof window !== "undefined") {
        const y = tabScrollRef.current[next] ?? 0;
        requestAnimationFrame(() => window.scrollTo(0, y));
      }
    };
  const todayLockedSlip = me ? lockedSlipForDate(me.date) : null;
  const checkoutDate = activeSession
    ? activeSession.work_date
    : (me?.date ?? "");
  const checkoutLockedSlip = checkoutDate
    ? lockedSlipForDate(checkoutDate)
    : null;
  const beforeJoiningToday = Boolean(me && joinDate && me.date < joinDate);
  const selectedDates = me
    ? enumerateDatesDesc(activeRange.from, activeRange.to).filter(
        (date) => date <= me.date && (!joinDate || date >= joinDate),
      )
    : [];
  const rangeDayMap = new Map(
    historySource.days.map((day) => [day.work_date, day]),
  );
  const rangeSessionsByDate = new Map<string, WorkingSession[]>();
  for (const session of historySource.sessions) {
    const list = rangeSessionsByDate.get(session.work_date);
    if (list) list.push(session);
    else rangeSessionsByDate.set(session.work_date, [session]);
  }
  const rangeReportsByDate = new Map(
    historySource.work_reports.map((report) => [report.work_date, report]),
  );
  const monthContexts = new Map<string, ReturnType<typeof monthSummary>>();
  if (me) {
    for (const month of new Set(
      selectedDates.map((date) => date.slice(0, 7)),
    )) {
      monthContexts.set(
        month,
        monthSummary(
          month,
          me.weekly_off ?? 0,
          me.employee,
          historySource.days,
          me.proration_policy ?? "calendar_days",
          historySource.sessions,
        ),
      );
    }
  }
  const selectedDaily = me
    ? selectedDates.map((date) => {
        const daySessions = rangeSessionsByDate.get(date) ?? [];
        const context = monthContexts.get(date.slice(0, 7));
        return {
          date,
          day: rangeDayMap.get(date),
          sessions: daySessions,
          report: rangeReportsByDate.get(date),
          summary: computeDailyEarningsSummary({
            date,
            day: rangeDayMap.get(date),
            daySessions,
            emp: me.employee,
            weekOff: me.weekly_off ?? 0,
            policy: me.proration_policy ?? "calendar_days",
            monthWorkingDays: context?.working ?? c?.working ?? 0,
            monthLength: period(date.slice(0, 7)).length,
          }),
        };
      })
    : [];
  const attendanceCounts = selectedDaily.reduce(
    (counts, item) => {
      const status = item.summary.status;
      if (status === "present") counts.present++;
      else if (status === "absent" || status === "unpaid") counts.absent++;
      else if (status === "half") counts.half++;
      else if (status === "leave") counts.leave++;
      else if (status === "off") counts.off++;
      else if (status === "missing" || status === "pending") counts.missing++;
      counts.actualSeconds += item.summary.actual_seconds;
      counts.payableSeconds += item.summary.payable_seconds;
      counts.completedSlots += item.summary.completed_slots;
      return counts;
    },
    {
      present: 0,
      absent: 0,
      half: 0,
      leave: 0,
      off: 0,
      missing: 0,
      actualSeconds: 0,
      payableSeconds: 0,
      completedSlots: 0,
    },
  );
  const calendarMonth = activeRange.from
    ? activeRange.from.slice(0, 7)
    : (c?.month ?? "");
  const calendarSummary =
    me && calendarMonth
      ? monthSummary(
          calendarMonth,
          me.weekly_off ?? 0,
          me.employee,
          historySource.days,
          me.proration_policy ?? "calendar_days",
          historySource.sessions,
        )
      : null;
  const salarySlips = [...(me?.history ?? []), ...slipsPage.items].filter(
    (slip, index, all) =>
      all.findIndex((candidate) => candidate.id === slip.id) === index,
  );
  const salaryMonths = new Set(selectedDates.map((date) => date.slice(0, 7)));
  const selectedSalarySlips = salarySlips.filter((slip) =>
    salaryMonths.has(
      `${slip.pay_year}-${String(slip.pay_month).padStart(2, "0")}`,
    ),
  );
  const salaryMonthBreakdown =
    me && salaryPreset !== "custom" && calendarMonth
      ? computeMonthlyEarningsBreakdown({
          month: calendarMonth,
          weekOff: me.weekly_off ?? 0,
          emp: me.employee,
          days: historySource.days,
          policy: me.proration_policy ?? "calendar_days",
          sessions: historySource.sessions,
          slips: salarySlips,
        })
      : null;
  const salaryEstimated = salaryMonthBreakdown
    ? salaryMonthBreakdown.estimated_monthly_earnings
    : selectedDaily.reduce(
        (total, item) => total + item.summary.estimated_earnings,
        0,
      );
  const salaryApproved =
    salaryMonthBreakdown?.approved_salary ??
    (selectedSalarySlips.length
      ? selectedSalarySlips.reduce(
          (total, slip) => total + Number(slip.net_pay || 0),
          0,
        )
      : null);
  const salaryPaid =
    salaryMonthBreakdown?.paid_salary ??
    selectedSalarySlips
      .filter((slip) => slip.status === "paid")
      .reduce((total, slip) => total + Number(slip.net_pay || 0), 0);
  const salaryOutstanding =
    salaryMonthBreakdown?.outstanding_salary ??
    selectedSalarySlips
      .filter((slip) => slip.status === "issued")
      .reduce((total, slip) => total + Number(slip.net_pay || 0), 0);
  const salaryRate = calendarSummary?.rate ?? 0;
  const salaryRateUnit =
    me?.employee.salary_type === "hourly"
      ? "per hour"
      : me?.employee.salary_type === "daily"
        ? "per day"
        : me?.employee.salary_type === "per_session"
          ? "per session"
          : [
                "fixed_monthly",
                "internship_stipend",
                "fixed_plus_commission",
              ].includes(me?.employee.salary_type ?? "")
            ? "per month"
            : null;
  return (
    <main
      className={
        "wf emp-shell" +
        (tab === "today"
          ? " emp-shell-today"
          : tab === "attendance" || tab === "salary" || tab === "profile"
            ? " emp-shell-sections"
            : "")
      }
    >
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
            <header className="emp-topbar">
              <div className="emp-brand">
                {tab === "today" && me.logo?.startsWith("https://") ? (
                  <span
                    className="wlogo"
                    style={{
                      backgroundImage: "url(" + JSON.stringify(me.logo) + ")",
                    }}
                  />
                ) : (
                  <span className="emp-identity-avatar" aria-hidden="true">
                    {short(me.employee.full_name)}
                  </span>
                )}
                <div style={{ minWidth: 0 }}>
                  <h2>{me.employee.full_name}</h2>
                  <small>
                    {me.employee.employee_code} · {me.name}
                    {me.employee.designation
                      ? ` · ${me.employee.designation}`
                      : ""}
                  </small>
                </div>
              </div>
              <nav
                className="emp-tabs-desktop"
                aria-label="Employee portal sections"
              >
                {(
                  [
                    ["today", "Today"],
                    ["attendance", "Attendance & Reports"],
                    ["salary", "Salary"],
                    ["profile", "Profile"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={tab === k ? "wmain" : ""}
                    aria-current={tab === k ? "page" : undefined}
                    onClick={() => switchTab(k)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              <button
                type="button"
                onClick={() => void act("logout")}
                aria-label="Sign out of employee portal"
              >
                Sign out
              </button>
            </header>

            {tab === "today" && (
              <section className="emp-today-layout">
                <div className="emp-today-left">
                  <section className="wbox emp-attendance-card">
                    <div className="emp-card-heading">
                      <div>
                        <p className="emp-eyebrow">Employee attendance</p>
                        <h1>
                          Today,{" "}
                          {new Date(me.date + "T12:00:00").toLocaleDateString(
                            "en-IN",
                            {
                              weekday: "short",
                              day: "numeric",
                              month: "short",
                            },
                          )}
                        </h1>
                      </div>
                      {(() => {
                        const effectiveTodayStatus = activeSession
                          ? "active"
                          : resolveEffectiveDayStatus({
                              date: me.date,
                              day: today,
                              daySessions: todaySessions,
                              weekOff: me.weekly_off ?? 0,
                              joiningDate: joinDate,
                            });
                        return (
                          <span
                            className={
                              "emp-status-pill " + effectiveTodayStatus
                            }
                          >
                            <i aria-hidden="true" />
                            {plainStatusLabel(effectiveTodayStatus)}
                          </span>
                        );
                      })()}
                    </div>

                    {!me.self && (
                      <div className="emp-info-banner">
                        Attendance is managed by your organisation.
                        {me.work_reports_enabled !== false
                          ? " Attendance is view-only, and you can still submit your daily work report below."
                          : ""}
                      </div>
                    )}

                    {activeSession ? (
                      <div className="emp-active-slot">
                        <IsolatedWorkingTimer
                          clockIn={activeSession.clock_in}
                          scheduledEndAt={activeSession.scheduled_end_at}
                          autoCheckoutAt={activeSession.auto_checkout_at}
                          timezone={me.timezone}
                        />
                        <div className="emp-active-slot-copy">
                          <b>
                            Slot {activeSession.session_number}
                            {activeSession.work_topic
                              ? " - " + activeSession.work_topic
                              : ""}
                          </b>
                          <small>
                            Started at{" "}
                            {clock(activeSession.clock_in, me.timezone)}
                          </small>
                        </div>
                        {checkoutLockedSlip && (
                          <div className="emp-lock-banner" role="alert">
                            Check-out is locked because salary slip{" "}
                            <b>{checkoutLockedSlip.slip_number}</b> has already
                            been issued for this period. Contact HR.
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={busy || Boolean(checkoutLockedSlip)}
                          className="wmain emp-hero-btn"
                          onClick={() =>
                            void act("out", { session_id: activeSession.id })
                          }
                        >
                          {busy
                            ? "Checking out..."
                            : checkoutLockedSlip
                              ? "Check Out Locked - Contact HR"
                              : "Check out"}
                        </button>
                      </div>
                    ) : !me.self ? null : beforeJoiningToday ? (
                      <div className="emp-info-banner">
                        Self check-in starts on your joining date ({joinDate}).
                      </div>
                    ) : todayLockedSlip ? (
                      <div className="emp-checkin-disabled">
                        <div className="emp-lock-banner" role="alert">
                          Check-in is locked because salary slip{" "}
                          <b>{todayLockedSlip.slip_number}</b> has already been
                          issued for this period. Contact HR.
                        </div>
                        <button
                          type="button"
                          disabled
                          className="wmain emp-hero-btn"
                        >
                          Check In Locked - Contact HR
                        </button>
                      </div>
                    ) : me.attendance_mode === "multiple" ||
                      (todaySessions.length === 0 &&
                        (!today || today.mark === "pending")) ? (
                      <form
                        className="emp-checkin-form"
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
                          void act(
                            "in",
                            trimmed ? { work_topic: trimmed } : {},
                          );
                        }}
                      >
                        {me.slot_based_enabled && me.require_work_topic && (
                          <label>
                            Class Topic / Planned Work *
                            <input
                              type="text"
                              placeholder="e.g. Physics - Laws of Motion"
                              value={topic}
                              maxLength={240}
                              onChange={(e) => setTopic(e.target.value)}
                            />
                            <small>
                              This topic is saved with the attendance slot.
                            </small>
                          </label>
                        )}
                        <button
                          disabled={busy}
                          className="wmain emp-hero-btn"
                          type="submit"
                        >
                          {busy
                            ? "Checking in..."
                            : me.slot_based_enabled && me.require_work_topic
                              ? todaySessions.length > 0
                                ? "Submit Topic & Start Next Slot"
                                : "Submit & Check In"
                              : todaySessions.length > 0
                                ? "Start next slot"
                                : "Check in"}
                        </button>
                      </form>
                    ) : (
                      <div className="emp-info-banner">
                        Today&apos;s attendance is already recorded (
                        {today ? plainStatusLabel(today.mark) : "Completed"}).
                      </div>
                    )}
                  </section>
                </div>

                <div className="emp-today-right">
                  <div className="emp-summary-grid">
                    {showSlots && (
                      <div className="emp-stat">
                        <small>Completed actual</small>
                        <strong>{completedTodayHours}h</strong>
                        <span>Closed slots</span>
                      </div>
                    )}
                    {showSlots && (
                      <div className="emp-stat">
                        <small>Payable time</small>
                        <strong>{payableTodayHours}h</strong>
                        <span>Grace excluded</span>
                      </div>
                    )}
                    <div className="emp-stat emp-stat-accent">
                      <small>Today - provisional</small>
                      <strong>
                        {formatMoney(estimatedTodayEarnings, "INR")}
                      </strong>
                      <span>Not finalised</span>
                    </div>
                    {monthlyBreakdown && (
                      <div className="emp-stat">
                        <small>This month - estimate</small>
                        <strong>
                          {formatMoney(
                            monthlyBreakdown.estimated_monthly_earnings,
                            "INR",
                          )}
                        </strong>
                        <span>Provisional</span>
                      </div>
                    )}
                  </div>

                  {showSlots && todaySessions.length > 0 && (
                    <section className="wbox emp-slots-panel">
                      <div className="emp-section-heading">
                        <div>
                          <h2>Today&apos;s slots &amp; reports</h2>
                        </div>
                        <span className="emp-section-meta">
                          {
                            todaySessions.filter((s) =>
                              Boolean(s.work_report?.trim()),
                            ).length
                          }{" "}
                          saved ·{" "}
                          {
                            todaySessions.filter(
                              (s) => !s.work_report?.trim(),
                            ).length
                          }{" "}
                          pending
                        </span>
                      </div>
                      <div className="emp-slot-list">
                        {[...todaySessions]
                          .sort((a, b) => b.session_number - a.session_number)
                          .map((session) => {
                            const payableSeconds =
                              sessionPayableSeconds(session);
                            const isActive =
                              session.status === "active" && !session.clock_out;
                            const hasSavedReport = Boolean(
                              session.work_report?.trim(),
                            );
                            const isEditing =
                              !hasSavedReport || editingSlotId === session.id;
                            const draftVal =
                              slotReportDrafts[session.id] ??
                              session.work_report ??
                              "";
                            const slotLocked = Boolean(
                              lockedSlipForDate(session.work_date),
                            );
                            return (
                              <article
                                className={
                                  "emp-slot-card" +
                                  (isActive ? " is-active" : "")
                                }
                                key={session.id}
                              >
                                <div className="emp-slot-header">
                                  <span className="emp-slot-number">
                                    {session.session_number}
                                  </span>
                                  <div className="emp-slot-main">
                                    <div className="emp-slot-title-row">
                                      <b>
                                        {session.work_topic ||
                                          "Attendance slot"}
                                      </b>
                                      <span
                                        className={
                                          "emp-slot-state" +
                                          (isActive
                                            ? " active"
                                            : hasSavedReport
                                              ? " saved"
                                              : "")
                                        }
                                      >
                                        {isActive
                                          ? "• Active"
                                          : hasSavedReport
                                            ? "✓ Report saved"
                                            : "Completed"}
                                      </span>
                                    </div>
                                    <small>
                                      {clock(session.clock_in, me.timezone)} –{" "}
                                      {session.clock_out
                                        ? clock(session.clock_out, me.timezone)
                                        : "now"}
                                      {isActive
                                        ? " · Running"
                                        : " · Payable " +
                                          Math.round(payableSeconds / 60) +
                                          "m"}
                                      {session.checkout_method === "auto"
                                        ? " · Auto checkout"
                                        : ""}
                                    </small>
                                  </div>
                                </div>
                                {me.work_reports_enabled !== false && (
                                  <div className="emp-slot-report-box">
                                    <small className="emp-slot-report-label">
                                      Slot {session.session_number} work report
                                    </small>
                                    {isEditing ? (
                                      <form
                                        onSubmit={(e) => {
                                          e.preventDefault();
                                          void handleSaveSlotReport(session.id);
                                        }}
                                      >
                                        <textarea
                                          rows={2}
                                          maxLength={4000}
                                          disabled={slotLocked}
                                          aria-label={`Slot ${session.session_number} work report`}
                                          placeholder="Is slot me kya hua?"
                                          value={draftVal}
                                          onChange={(e) =>
                                            setSlotReportDrafts((prev) => ({
                                              ...prev,
                                              [session.id]: e.target.value,
                                            }))
                                          }
                                        />
                                        <div className="emp-slot-report-actions">
                                          {hasSavedReport && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setEditingSlotId(null)
                                              }
                                            >
                                              Cancel
                                            </button>
                                          )}
                                          <button
                                            type="submit"
                                            className="wmain"
                                            disabled={
                                              slotLocked ||
                                              savingSlotId === session.id
                                            }
                                          >
                                            {savingSlotId === session.id
                                              ? "Saving…"
                                              : `Save slot ${session.session_number} report`}
                                          </button>
                                        </div>
                                      </form>
                                    ) : (
                                      <>
                                        <p className="emp-slot-report-text">
                                          {session.work_report}
                                        </p>
                                        {!slotLocked && (
                                          <div className="emp-slot-report-actions">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setSlotReportDrafts((prev) => ({
                                                  ...prev,
                                                  [session.id]:
                                                    session.work_report ?? "",
                                                }));
                                                setEditingSlotId(session.id);
                                              }}
                                            >
                                              Edit report
                                            </button>
                                          </div>
                                        )}
                                      </>
                                    )}
                                  </div>
                                )}
                              </article>
                            );
                          })}
                      </div>
                    </section>
                  )}

                  {me.work_reports_enabled !== false &&
                    todaySessions.length === 0 && (
                    <section className="wbox emp-daily-report">
                      <div className="emp-section-heading">
                        <div>
                          <p className="emp-eyebrow">One report for today</p>
                          <h2>Daily Work Report</h2>
                        </div>
                        {todayReport && (
                          <span className="emp-report-saved">Saved</span>
                        )}
                      </div>
                      {todayLockedSlip && (
                        <div className="emp-lock-banner" role="alert">
                          Daily work reports are locked because salary slip{" "}
                          <b>{todayLockedSlip.slip_number}</b> has already been
                          issued for this period. Contact HR.
                        </div>
                      )}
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
                          disabled={Boolean(todayLockedSlip)}
                          aria-label="Daily Work Report"
                          placeholder="Summarise your work, topics taught, tasks completed, or remarks for today..."
                          value={reportText}
                          onChange={(e) => {
                            setReportText(e.target.value);
                            setReportDirty(true);
                          }}
                        />
                        <div className="emp-report-actions">
                          <small>
                            {reportText.length}/4000 characters
                            {todayReport
                              ? " - Updated " +
                                clock(todayReport.updated_at, me.timezone)
                              : ""}
                          </small>
                          <button
                            disabled={
                              busy ||
                              Boolean(todayLockedSlip) ||
                              (!reportDirty && Boolean(todayReport))
                            }
                            className="wmain"
                            type="submit"
                          >
                            {busy ? "Saving..." : "Save daily report"}
                          </button>
                        </div>
                      </form>
                    </section>
                  )}
                </div>
              </section>
            )}

            {tab === "attendance" && (
              <div className="emp-section-page">
                <div className="emp-section-intro">
                  <div>
                    <p className="emp-eyebrow">People / Attendance</p>
                    <h1>Attendance &amp; Reports</h1>
                    <p>Monthly attendance, working time and daily reports.</p>
                  </div>
                  <span className="emp-period-label">{calendarMonth}</span>
                </div>
                <div
                  className="emp-filter-row"
                  aria-label="Attendance date filters"
                >
                  {(
                    [
                      ["this_month", "Current Month"],
                      ["today", "Today"],
                      ["yesterday", "Yesterday"],
                      ["this_week", "This Week"],
                      ["last_month", "Last Month"],
                      ["custom", "Custom Range"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={preset === key ? "is-selected" : ""}
                      aria-pressed={preset === key}
                      onClick={() => setPreset(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {preset === "custom" && (
                  <div className="emp-date-range">
                    <label>
                      From
                      <input
                        type="date"
                        aria-label="From date"
                        value={customFrom}
                        min={joinDate ?? undefined}
                        max={me.date}
                        onChange={(e) => setCustomFrom(e.target.value)}
                      />
                    </label>
                    <span>to</span>
                    <label>
                      To
                      <input
                        type="date"
                        aria-label="To date"
                        value={customTo}
                        min={joinDate ?? undefined}
                        max={me.date}
                        onChange={(e) => setCustomTo(e.target.value)}
                      />
                    </label>
                  </div>
                )}
                <div className="emp-attendance-stats">
                  {[
                    ["Present", attendanceCounts.present, "days"],
                    ["Absent", attendanceCounts.absent, "days"],
                    ["Half-day", attendanceCounts.half, "days"],
                    ["Leave", attendanceCounts.leave, "days"],
                    ["Weekly off", attendanceCounts.off, "days"],
                    [
                      "Not marked",
                      attendanceCounts.missing,
                      attendanceCounts.missing === 1 ? "day" : "days",
                    ],
                  ].map(([label, value, detail]) => (
                    <div className="emp-section-stat" key={label}>
                      <small>{label}</small>
                      <strong>{value}</strong>
                      <span>{detail}</span>
                    </div>
                  ))}
                  <div className="emp-section-stat emp-section-stat-wide">
                    <small>Actual / payable time</small>
                    <strong>
                      {formatDurationSeconds(attendanceCounts.actualSeconds)} /{" "}
                      {formatDurationSeconds(attendanceCounts.payableSeconds)}
                    </strong>
                    <span>Across selected dates</span>
                  </div>
                  <div className="emp-section-stat">
                    <small>Unpaid duration</small>
                    <strong>
                      {formatDurationSeconds(
                        Math.max(
                          0,
                          attendanceCounts.actualSeconds -
                            attendanceCounts.payableSeconds,
                        ),
                      )}
                    </strong>
                    <span>Actual minus payable</span>
                  </div>
                  <div className="emp-section-stat">
                    <small>Completed slots</small>
                    <strong>{attendanceCounts.completedSlots}</strong>
                    <span>Selected dates</span>
                  </div>
                </div>
                <div className="emp-attendance-columns">
                  <section className="wbox emp-calendar-panel">
                    <div className="emp-panel-heading">
                      <div>
                        <p className="emp-eyebrow">Month at a glance</p>
                        <h2>
                          {calendarMonth
                            ? new Date(
                                calendarMonth + "-01T12:00:00",
                              ).toLocaleDateString("en-IN", {
                                month: "long",
                                year: "numeric",
                              })
                            : "Attendance"}
                        </h2>
                      </div>
                      <span className="emp-section-meta">
                        P Present · A Absent · H Half · L Leave · W Off
                      </span>
                    </div>
                    <div className="emp-attendance-calendar">
                      {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(
                        (day) => (
                          <span className="emp-calendar-weekday" key={day}>
                            {day}
                          </span>
                        ),
                      )}
                      {calendarSummary?.calendar.map((rawStatus, index) => {
                        const dayNumber = index + 1;
                        const date =
                          calendarMonth +
                          "-" +
                          String(dayNumber).padStart(2, "0");
                        const beforeJoining = Boolean(
                          joinDate && date < joinDate,
                        );
                        const inRange =
                          date >= activeRange.from &&
                          date <= activeRange.to &&
                          date <= me.date;
                        const status = beforeJoining
                          ? "before"
                          : inRange
                            ? rawStatus
                            : "future";
                        const statusClass =
                          status === "missing" || status === "pending"
                            ? "pending"
                            : status === "unpaid"
                              ? "absent"
                              : status;
                        const mark =
                          status === "present"
                            ? "P"
                            : status === "active"
                              ? "•"
                              : status === "incomplete"
                                ? "!"
                                : status === "absent"
                                  ? "A"
                                  : status === "half"
                                    ? "H"
                                    : status === "leave"
                                      ? "L"
                                      : status === "unpaid"
                                        ? "A"
                                        : status === "off"
                                          ? "W"
                                          : status === "before"
                                            ? "-"
                                            : status === "future"
                                              ? ""
                                              : "?";
                        const style =
                          index === 0
                            ? {
                                gridColumnStart:
                                  ((new Date(
                                    calendarMonth + "-01T00:00:00Z",
                                  ).getUTCDay() +
                                    6) %
                                    7) +
                                  1,
                              }
                            : undefined;
                        return (
                          <span
                            key={date}
                            className={
                              "emp-calendar-day " +
                              statusClass +
                              (date === me.date ? " is-today" : "") +
                              (status === "before" ? " is-before" : "")
                            }
                            style={style}
                            title={date + " · " + plainStatusLabel(status)}
                            aria-label={date + ", " + plainStatusLabel(status)}
                          >
                            <b>{dayNumber}</b>
                            <small>{mark}</small>
                          </span>
                        );
                      })}
                    </div>
                    <div className="emp-calendar-legend">
                      <span>
                        <i className="present" />
                        Present
                      </span>
                      <span>
                        <i className="absent" />
                        Absent
                      </span>
                      <span>
                        <i className="half" />
                        Half-day
                      </span>
                      <span>
                        <i className="leave" />
                        Leave
                      </span>
                      <span>
                        <i className="off" />
                        Weekly off
                      </span>
                      <span>
                        <i className="pending" />
                        Not marked
                      </span>
                    </div>
                  </section>
                  <section className="wbox emp-history-panel">
                    <div className="emp-panel-heading">
                      <div>
                        <p className="emp-eyebrow">Daily details</p>
                        <h2>Date-wise history</h2>
                      </div>
                      <span className="emp-section-meta">
                        {selectedDaily.length} dates
                      </span>
                    </div>
                    {rangeBusy ? (
                      <div className="emp-history-loading">
                        <div className="emp-skel" />
                        <div className="emp-skel" />
                      </div>
                    ) : selectedDaily.length === 0 ? (
                      <div className="emp-empty-state">
                        No attendance dates in this range.
                      </div>
                    ) : (
                      <div className="emp-history-list">
                        {selectedDaily.map(
                          ({ date, sessions, report, summary }) => {
                            const open = expandedDate === date;
                            const reportStatus = computeDayReportStatus({
                              sessions,
                              dailyReport: report,
                              dayStatus: summary.status,
                            });
                            const slipPool = [
                              ...(me?.history ?? []),
                              ...slipsPage.items,
                            ];
                            const payInfo = computeDatePaymentStatus({
                              date,
                              estimatedEarnings: summary.estimated_earnings,
                              slips: slipPool,
                            });
                            const displayEarnings =
                              payInfo.is_finalized &&
                              payInfo.is_single_day_slip &&
                              payInfo.recorded_slip_net_pay !== null
                                ? payInfo.recorded_slip_net_pay
                                : summary.estimated_earnings;
                            const reportClass =
                              reportStatus === "Report Saved"
                                ? "saved"
                                : reportStatus === "Partially Saved"
                                  ? "partial"
                                  : reportStatus === "Pending Report"
                                    ? "pending"
                                    : "none";
                            const payClass =
                              payInfo.payment_status === "Paid"
                                ? "paid"
                                : payInfo.payment_status === "Unpaid"
                                  ? "unpaid"
                                  : payInfo.payment_status === "Estimated"
                                    ? "estimated"
                                    : "none";
                            return (
                              <article className="emp-history-day" key={date}>
                                <button
                                  type="button"
                                  className="emp-history-toggle"
                                  aria-expanded={open}
                                  onClick={() =>
                                    setExpandedDate(open ? null : date)
                                  }
                                >
                                  <span className="emp-history-date">
                                    <b>
                                      {new Date(
                                        date + "T12:00:00",
                                      ).toLocaleDateString("en-IN", {
                                        day: "numeric",
                                        month: "short",
                                      })}
                                    </b>
                                    <small>
                                      {plainStatusLabel(summary.status)}
                                    </small>
                                  </span>
                                  <span className="emp-history-summary">
                                    <span>
                                      {summary.completed_slots}{" "}
                                      {summary.completed_slots === 1
                                        ? "slot"
                                        : "slots"}{" "}
                                      · Actual{" "}
                                      {formatDurationSeconds(
                                        summary.actual_seconds,
                                      )}{" "}
                                      · Payable{" "}
                                      {formatDurationSeconds(
                                        summary.payable_seconds,
                                      )}
                                    </span>
                                    <span className="emp-history-badges">
                                      <strong className="emp-history-earning">
                                        {formatMoney(displayEarnings, "INR")}
                                      </strong>
                                      <span
                                        className={"emp-pay-badge " + payClass}
                                      >
                                        {payInfo.payment_status}
                                        {payInfo.slip_number
                                          ? ` (${payInfo.slip_number})`
                                          : ""}
                                      </span>
                                      <span
                                        className={
                                          "emp-report-badge " + reportClass
                                        }
                                      >
                                        {reportStatus}
                                      </span>
                                    </span>
                                  </span>
                                  <span
                                    className="emp-history-chevron"
                                    aria-hidden="true"
                                  >
                                    {open ? "-" : "+"}
                                  </span>
                                </button>
                                {open && (
                                  <div className="emp-history-details">
                                    {showSlots && (
                                      <div className="emp-history-slots">
                                        <h3>Attendance slots</h3>
                                        {sessions.length === 0 ? (
                                          <p>No recorded slots.</p>
                                        ) : (
                                          sessions.map((session) => {
                                            const sAct =
                                              sessionActualSeconds(session);
                                            const sPay =
                                              sessionPayableSeconds(session);
                                            const sUnpaid = Math.max(
                                              0,
                                              sAct - sPay,
                                            );
                                            const slotEarning =
                                              isHourly && sPay > 0
                                                ? calculateSlotHourlyEarnings(
                                                    sPay,
                                                    hourlyRate,
                                                  )
                                                : null;
                                            return (
                                              <div
                                                className="emp-history-slot"
                                                key={session.id}
                                              >
                                                <span className="emp-slot-number">
                                                  {session.session_number}
                                                </span>
                                                <div>
                                                  <b>
                                                    {session.work_topic ||
                                                      "Attendance slot"}
                                                  </b>
                                                  <small>
                                                    {clock(
                                                      session.clock_in,
                                                      me.timezone,
                                                    )}{" "}
                                                    -{" "}
                                                    {session.clock_out
                                                      ? clock(
                                                          session.clock_out,
                                                          me.timezone,
                                                        )
                                                      : "Active"}
                                                    {session.checkout_method
                                                      ? " · " +
                                                        session.checkout_method +
                                                        " checkout"
                                                      : ""}
                                                  </small>
                                                  <small>
                                                    Actual{" "}
                                                    {formatDurationSeconds(
                                                      sAct,
                                                    )}{" "}
                                                    · Payable{" "}
                                                    {formatDurationSeconds(
                                                      sPay,
                                                    )}
                                                    {sUnpaid > 0
                                                      ? ` · Unpaid ${formatDurationSeconds(sUnpaid)}`
                                                      : ""}
                                                  </small>
                                                  {session.work_report && (
                                                    <small className="emp-history-slot-report">
                                                      Work report:{" "}
                                                      {session.work_report}
                                                    </small>
                                                  )}
                                                </div>
                                                <strong>
                                                  {slotEarning !== null
                                                    ? formatMoney(
                                                        slotEarning,
                                                        "INR",
                                                      )
                                                    : formatDurationSeconds(
                                                        sPay,
                                                      )}
                                                </strong>
                                              </div>
                                            );
                                          })
                                        )}
                                      </div>
                                    )}
                                    <div className="emp-history-report">
                                      <div>
                                        <h3>Daily Work Report</h3>
                                        {report && (
                                          <small>
                                            Updated{" "}
                                            {clock(
                                              report.updated_at,
                                              me.timezone,
                                            )}
                                          </small>
                                        )}
                                      </div>
                                      <p>
                                        {report?.content ||
                                          "No daily report submitted."}
                                      </p>
                                    </div>
                                  </div>
                                )}
                              </article>
                            );
                          },
                        )}
                      </div>
                    )}
                  </section>
                </div>
              </div>
            )}

            {tab === "salary" && (
              <div className="emp-section-page">
                <div className="emp-section-intro">
                  <div>
                    <p className="emp-eyebrow">People / Payroll</p>
                    <h1>Salary</h1>
                    <p>Provisional earnings and issued salary details.</p>
                  </div>
                  <span className="emp-period-label">
                    {salaryPreset === "custom"
                      ? "Custom date range"
                      : calendarMonth}
                  </span>
                </div>
                <div
                  className="emp-filter-row"
                  aria-label="Salary date filters"
                >
                  {(
                    [
                      ["this_month", "Current Month"],
                      ["last_month", "Last Month"],
                      ["custom", "Custom Range"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={salaryPreset === key ? "is-selected" : ""}
                      aria-pressed={salaryPreset === key}
                      onClick={() => setSalaryPreset(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {salaryPreset === "custom" && (
                  <div className="emp-date-range">
                    <label>
                      From
                      <input
                        type="date"
                        aria-label="Salary from date"
                        value={salaryCustomFrom}
                        min={joinDate ?? undefined}
                        max={me.date}
                        onChange={(e) => setSalaryCustomFrom(e.target.value)}
                      />
                    </label>
                    <span>to</span>
                    <label>
                      To
                      <input
                        type="date"
                        aria-label="Salary to date"
                        value={salaryCustomTo}
                        min={joinDate ?? undefined}
                        max={me.date}
                        onChange={(e) => setSalaryCustomTo(e.target.value)}
                      />
                    </label>
                  </div>
                )}
                <section className="emp-salary-hero">
                  <div>
                    <p className="emp-eyebrow">
                      Estimated earnings ·{" "}
                      {salaryPreset === "custom"
                        ? "selected range"
                        : calendarMonth}{" "}
                      · provisional
                    </p>
                    <strong className="emp-salary-estimate">
                      {formatMoney(salaryEstimated, "INR")}
                    </strong>
                    <p className="emp-salary-meta">
                      <span>
                        {me.employee.salary_type.replaceAll("_", " ")}
                      </span>
                      {salaryRateUnit && (
                        <span>
                          Rate {formatMoney(salaryRate, "INR")} /{" "}
                          {salaryRateUnit.replace("per ", "")}
                        </span>
                      )}
                      {me.employee.salary_type === "hourly" && (
                        <>
                          <span>
                            Actual{" "}
                            {formatDurationSeconds(
                              attendanceCounts.actualSeconds,
                            )}
                          </span>
                          <span>
                            Payable{" "}
                            {formatDurationSeconds(
                              attendanceCounts.payableSeconds,
                            )}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  <span className="emp-provisional-badge">Provisional</span>
                </section>
                <div className="emp-salary-summary">
                  <div className="emp-financial-stat">
                    <small>Approved salary</small>
                    <strong>
                      {salaryApproved === null
                        ? "Not issued"
                        : formatMoney(salaryApproved, "INR")}
                    </strong>
                    <span>
                      {salaryApproved === null
                        ? "Not approved yet"
                        : salaryPreset === "custom"
                          ? "Issued periods in range"
                          : calendarMonth}
                    </span>
                  </div>
                  <div className="emp-financial-stat">
                    <small>Paid salary</small>
                    <strong>{formatMoney(salaryPaid, "INR")}</strong>
                    <span>Recorded payments</span>
                  </div>
                  <div className="emp-financial-stat">
                    <small>Outstanding</small>
                    <strong>{formatMoney(salaryOutstanding, "INR")}</strong>
                    <span>Issued, unpaid slips</span>
                  </div>
                </div>
                <div className="emp-salary-columns">
                  <section className="wbox emp-earnings-panel">
                    <div className="emp-panel-heading">
                      <div>
                        <p className="emp-eyebrow">Selected period</p>
                        <h2>Date-wise earnings</h2>
                      </div>
                      <span className="emp-section-meta">
                        {selectedDaily.length} dates
                      </span>
                    </div>
                    {rangeBusy ? (
                      <div className="emp-skel" />
                    ) : selectedDaily.length === 0 ? (
                      <div className="emp-empty-state">
                        No earning dates in this range.
                      </div>
                    ) : (
                      <div className="emp-earnings-list">
                        {selectedDaily.map(({ date, summary }) => (
                          <div className="emp-earning-row" key={date}>
                            <div className="emp-earning-date">
                              <b>
                                {new Date(
                                  date + "T12:00:00",
                                ).toLocaleDateString("en-IN", {
                                  day: "numeric",
                                  month: "short",
                                })}
                              </b>
                              <small>{plainStatusLabel(summary.status)}</small>
                            </div>
                            {me.employee.salary_type === "hourly" && (
                              <span className="emp-earning-time">
                                Actual {summary.actual_hours}h · Payable{" "}
                                {summary.payable_hours}h
                              </span>
                            )}
                            {showSlots && (
                              <span className="emp-earning-slots">
                                {summary.completed_slots}{" "}
                                {summary.completed_slots === 1
                                  ? "slot"
                                  : "slots"}
                              </span>
                            )}
                            <strong>
                              {formatMoney(summary.estimated_earnings, "INR")}
                            </strong>
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="emp-earnings-note">
                      Estimated earnings remain provisional until payroll is
                      approved by HR.
                    </p>
                  </section>
                  <section className="wbox emp-slips-panel">
                    <div className="emp-panel-heading">
                      <div>
                        <p className="emp-eyebrow">Payroll records</p>
                        <h2>Salary slips</h2>
                      </div>
                      <span className="emp-section-meta">Issued and paid</span>
                    </div>
                    {slipsPage.loading && !slipsPage.loaded && (
                      <div className="emp-skel" />
                    )}
                    {slipsPage.loaded && selectedSalarySlips.length === 0 && (
                      <div className="emp-empty-state">
                        No issued salary slips in this period.
                      </div>
                    )}
                    {selectedSalarySlips.map((slip) => (
                      <div className="emp-slip-row" key={slip.id}>
                        <div>
                          <b>
                            {new Date(
                              slip.pay_year,
                              slip.pay_month - 1,
                              1,
                            ).toLocaleDateString("en-IN", {
                              month: "long",
                              year: "numeric",
                            })}
                          </b>
                          <small>
                            {slip.slip_number}
                            {slip.issue_date
                              ? " · Issued " + slip.issue_date
                              : ""}
                            {slip.payment_date
                              ? " · Paid " + slip.payment_date
                              : ""}
                          </small>
                        </div>
                        <div className="emp-slip-amount">
                          <b>{formatMoney(Number(slip.net_pay), "INR")}</b>
                          <span
                            className={
                              slip.status === "paid" ? "is-paid" : "is-issued"
                            }
                          >
                            {slip.status === "paid" ? "Paid" : "Issued"}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void act("pdf", { id: slip.id })}
                        >
                          Download PDF
                        </button>
                      </div>
                    ))}
                    {slipsPage.hasMore && (
                      <button
                        className="emp-load-more"
                        type="button"
                        disabled={slipsPage.loading}
                        onClick={() =>
                          void loadSlips(slipsPage.items.length, true)
                        }
                      >
                        {slipsPage.loading
                          ? "Loading..."
                          : "Load more salary slips"}
                      </button>
                    )}
                  </section>
                </div>
              </div>
            )}

            {tab === "profile" && (
              <div className="emp-section-page">
                <div className="emp-section-intro">
                  <div>
                    <p className="emp-eyebrow">People / Employee</p>
                    <h1>My profile</h1>
                    <p>Your read-only employment and contact details.</p>
                  </div>
                </div>
                <section className="emp-profile-identity">
                  <span className="emp-profile-avatar">
                    {short(me.employee.full_name)}
                  </span>
                  <div className="emp-profile-heading">
                    <h2>{activeProfile?.full_name ?? me.employee.full_name}</h2>
                    <p>
                      {activeProfile?.designation ||
                        me.employee.designation ||
                        "Employee"}
                      {activeProfile?.department || me.employee.department
                        ? " · " +
                          (activeProfile?.department || me.employee.department)
                        : ""}{" "}
                      ·{" "}
                      {activeProfile?.employee_code ??
                        me.employee.employee_code}
                    </p>
                  </div>
                  <span className="emp-profile-status">
                    {activeProfile?.status ?? "Read only"}
                  </span>
                </section>
                <div className="emp-profile-toolbar">
                  <span>
                    {activeProfile?.masked && !revealedProfile
                      ? "Sensitive details are masked."
                      : "Profile information is read only."}
                  </span>
                  <button
                    type="button"
                    disabled={profileBusy}
                    aria-pressed={Boolean(revealedProfile)}
                    title={
                      revealedProfile
                        ? "Hide sensitive details"
                        : "Show sensitive details"
                    }
                    onClick={() =>
                      revealedProfile
                        ? setRevealedProfile(null)
                        : void loadProfile(true)
                    }
                  >
                    {profileBusy
                      ? "Loading..."
                      : revealedProfile
                        ? "Hide sensitive details"
                        : "Reveal sensitive details"}
                  </button>
                </div>
                {!activeProfile ? (
                  <div className="emp-profile-grid">
                    <div className="emp-skel" />
                    <div className="emp-skel" />
                    <div className="emp-skel" />
                  </div>
                ) : (
                  <div className="emp-profile-grid">
                    <section className="wbox emp-profile-card">
                      <div className="emp-panel-heading">
                        <div>
                          <p className="emp-eyebrow">Contact</p>
                          <h2>Personal information</h2>
                        </div>
                      </div>
                      <div className="emp-profile-fields">
                        <div className="emp-profile-field">
                          <span>Email</span>
                          <b>{activeProfile.email || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Phone</span>
                          <b>{activeProfile.phone || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>WhatsApp</span>
                          <b>
                            {activeProfile.whatsapp_number
                              ? activeProfile.whatsapp_country_code +
                                " " +
                                activeProfile.whatsapp_number
                              : "—"}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>WhatsApp consent</span>
                          <b>{activeProfile.whatsapp_consent ? "Yes" : "No"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>WhatsApp verified</span>
                          <b>
                            {activeProfile.whatsapp_verified ? "Yes" : "No"}
                          </b>
                        </div>
                      </div>
                    </section>
                    <section className="wbox emp-profile-card">
                      <div className="emp-panel-heading">
                        <div>
                          <p className="emp-eyebrow">Role and tenure</p>
                          <h2>Employment</h2>
                        </div>
                      </div>
                      <div className="emp-profile-fields">
                        <div className="emp-profile-field">
                          <span>Employee ID</span>
                          <b>{activeProfile.employee_code}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Department</span>
                          <b>{activeProfile.department || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Designation</span>
                          <b>{activeProfile.designation || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Joining date</span>
                          <b>{activeProfile.joining_date || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Employment type</span>
                          <b>
                            {activeProfile.employment_type.replaceAll("_", " ")}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Status</span>
                          <b>{activeProfile.status}</b>
                        </div>
                      </div>
                    </section>
                    <section className="wbox emp-profile-card">
                      <div className="emp-panel-heading">
                        <div>
                          <p className="emp-eyebrow">Pay details</p>
                          <h2>Compensation</h2>
                        </div>
                      </div>
                      <div className="emp-profile-fields">
                        <div className="emp-profile-field">
                          <span>Salary type</span>
                          <b>
                            {activeProfile.salary_type.replaceAll("_", " ")}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Rate</span>
                          <b>
                            {formatMoney(
                              Number(
                                activeProfile.salary_rate ||
                                  activeProfile.basic_salary ||
                                  0,
                              ),
                              "INR",
                            )}
                            {activeProfile.salary_type === "hourly"
                              ? " / hour"
                              : activeProfile.salary_type === "daily"
                                ? " / day"
                                : activeProfile.salary_type === "per_session"
                                  ? " / session"
                                  : ""}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Payment method</span>
                          <b>
                            {activeProfile.payment_method.replaceAll("_", " ")}
                          </b>
                        </div>
                      </div>
                    </section>
                    <section className="wbox emp-profile-card">
                      <div className="emp-panel-heading">
                        <div>
                          <p className="emp-eyebrow">Sensitive details</p>
                          <h2>Banking &amp; statutory</h2>
                        </div>
                        <span className="emp-section-meta">
                          {revealedProfile ? "Revealed" : "Masked"}
                        </span>
                      </div>
                      <div className="emp-profile-fields">
                        <div className="emp-profile-field">
                          <span>Bank</span>
                          <b>
                            {activeProfile.bank_details?.bank_name || "—"}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Account holder</span>
                          <b>
                            {activeProfile.bank_details?.account_holder ||
                              "—"}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Account number</span>
                          <b>
                            {activeProfile.bank_details?.account_number ||
                              "—"}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>IFSC</span>
                          <b>
                            {activeProfile.bank_details?.ifsc_code || "—"}
                          </b>
                        </div>
                        <div className="emp-profile-field">
                          <span>Branch</span>
                          <b>{activeProfile.bank_details?.branch || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>UPI ID</span>
                          <b>{activeProfile.upi_id || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>PAN</span>
                          <b>{activeProfile.pan || "—"}</b>
                        </div>
                        <div className="emp-profile-field">
                          <span>UAN</span>
                          <b>{activeProfile.uan || "—"}</b>
                        </div>
                      </div>
                    </section>
                  </div>
                )}
              </div>
            )}

            <nav
              className="emp-bottom-nav"
              aria-label="Mobile employee navigation"
            >
              {(
                [
                  ["today", "Today"],
                  ["attendance", "Attendance"],
                  ["salary", "Salary"],
                  ["profile", "Profile"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={tab === k ? "wmain" : ""}
                  aria-current={tab === k ? "page" : undefined}
                  onClick={() => switchTab(k)}
                >
                  {label}
                </button>
              ))}
            </nav>
          </>
        )
      )}
    </main>
  );
}
