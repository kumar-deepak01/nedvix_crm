-- 098_workforce_auto_present_and_reconciliation.sql
-- Additive migration after 097_workforce_slot_reports_and_period_locks.sql:
-- 1. Adds workforce_days.mark_overridden to reliably distinguish explicit HR overrides
--    (via workforce_mark) from automatically calculated marks (pending / half / present).
-- 2. Updates workforce_reconcile_day to recalculate automatic attendance status and hours
--    after every completed, added, closed, or cancelled slot using exact payable_seconds
--    for threshold comparisons (never rounded decimal hours), supporting automatic
--    Half-day -> Present promotion (and demotion on cancellation) while preserving
--    explicit HR overrides and locked payroll periods.
-- 3. Updates workforce_mark to flag explicit HR overrides (mark_overridden = true).
-- 4. Backfills existing unlocked 'pending' days with completed sessions using the same
--    employee-row lock order as workforce_insert_slip_checked to prevent races with
--    concurrent payroll finalization.

begin;

alter table public.workforce_days
  add column if not exists mark_overridden boolean not null default false;

-- Pre-098 non-pending marks were set explicitly (workforce_mark or pre-095 attendance);
-- preserve them as overrides.
update public.workforce_days
set mark_overridden = true
where mark <> 'pending'
  and not mark_overridden;

create or replace function public.workforce_reconcile_day(
  a uuid,
  e uuid,
  d date,
  actor_id uuid default null,
  reason_text text default null
) returns public.workforce_days
language plpgsql
set search_path = ''
as $$
declare
  v_first_in timestamptz;
  v_last_out timestamptz;
  v_actual_seconds numeric(12,3);
  v_payable_seconds numeric(12,3);
  v_actual_hours numeric(6,2);
  v_payable_hours numeric(6,2);
  v_valid_count integer;
  v_completed_count integer;
  v_full_min numeric(4,2);
  v_half_min numeric(4,2);
  v_full_min_sec numeric(12,3);
  v_half_min_sec numeric(12,3);
  v_auto_mark text := 'pending';
  v_day public.workforce_days;
begin
  select
    min(clock_in),
    max(clock_out) filter (where clock_out is not null),
    coalesce(sum(duration_seconds) filter (where status = 'completed' and clock_out is not null), 0),
    coalesce(sum(payable_seconds) filter (where status = 'completed' and clock_out is not null), 0),
    count(*)::int,
    count(*) filter (where status = 'completed' and clock_out is not null)::int
  into
    v_first_in, v_last_out,
    v_actual_seconds, v_payable_seconds,
    v_valid_count, v_completed_count
  from public.workforce_sessions
  where account_id = a
    and employee_id = e
    and work_date = d
    and status <> 'cancelled';

  v_payable_seconds := least(v_actual_seconds, greatest(0, v_payable_seconds));
  v_actual_hours := round((v_actual_seconds / 3600.0)::numeric, 2);
  v_payable_hours := round((v_payable_seconds / 3600.0)::numeric, 2);

  select full_day_min_hours, half_day_min_hours
  into v_full_min, v_half_min
  from public.workforce_portals
  where account_id = a;

  if v_completed_count > 0 then
    v_full_min_sec := case when v_full_min is not null then round((v_full_min * 3600.0)::numeric, 3) else null end;
    v_half_min_sec := case when v_half_min is not null then round((v_half_min * 3600.0)::numeric, 3) else null end;

    if v_full_min_sec is not null and v_payable_seconds < v_full_min_sec then
      if v_half_min_sec is not null and v_payable_seconds >= v_half_min_sec then
        v_auto_mark := 'half';
      else
        v_auto_mark := 'pending';
      end if;
    else
      v_auto_mark := 'present';
    end if;
  else
    v_auto_mark := 'pending';
  end if;

  select * into v_day
  from public.workforce_days
  where account_id = a and employee_id = e and work_date = d
  for update;

  if not found then
    if v_valid_count = 0 then
      return null;
    end if;
    insert into public.workforce_days (
      account_id, employee_id, work_date, mark, mark_overridden,
      hours, actual_hours, payable_hours, clock_in, clock_out, actor, reason
    ) values (
      a, e, d, v_auto_mark, false,
      v_payable_hours, v_actual_hours, v_payable_hours, v_first_in, v_last_out, actor_id, reason_text
    )
    returning * into v_day;
    return v_day;
  end if;

  update public.workforce_days
  set clock_in = case when v_valid_count = 0 then null else v_first_in end,
      clock_out = case when v_valid_count = 0 then null else v_last_out end,
      actual_hours = v_actual_hours,
      payable_hours = v_payable_hours,
      mark = case
        when public.workforce_days.mark_overridden then public.workforce_days.mark
        else v_auto_mark
      end,
      hours = case
        when public.workforce_days.mark_overridden then public.workforce_days.hours
        else v_payable_hours
      end,
      actor = coalesce(actor_id, public.workforce_days.actor),
      reason = coalesce(reason_text, public.workforce_days.reason),
      revision = public.workforce_days.revision + 1
  where account_id = a and employee_id = e and work_date = d
  returning * into v_day;

  return v_day;
end;
$$;

create or replace function public.workforce_mark(
  a uuid,
  u uuid,
  d date,
  changes jsonb
) returns void
language plpgsql
set search_path = ''
as $$
declare
  r record;
  previous public.workforce_days;
  saved public.workforce_days;
  zone_name text;
begin
  select coalesce(nullif(btrim(to_jsonb(ac)->>'timezone'), ''), 'Asia/Kolkata')
  into zone_name
  from public.accounts ac
  join public.workforce_portals p on ac.id = p.account_id
  where ac.id = a and p.active
  for share of p;

  if zone_name is null
     or d > (now() at time zone zone_name)::date
     or jsonb_array_length(changes) not between 1 and 200 then
    raise exception 'Invalid day';
  end if;

  for r in
    select * from jsonb_to_recordset(changes) x(
      employee_id uuid,
      mark text,
      revision integer,
      hours numeric,
      sessions integer,
      reason text
    )
    order by employee_id
  loop
    perform 1
    from public.payroll_employees
    where id = r.employee_id
      and account_id = a
      and status = 'active'
      and (joining_date is null or joining_date <= d)
    for update;
    if not found then
      raise exception 'Employee not eligible';
    end if;

    if public.workforce_is_date_locked(a, r.employee_id, d) then
      raise exception 'Payroll period locked';
    end if;

    select * into previous
    from public.workforce_days
    where account_id = a and employee_id = r.employee_id and work_date = d
    for update;

    if r.revision is distinct from coalesce(previous.revision, 0)
       or (previous.revision is not null and nullif(trim(r.reason), '') is null) then
      raise exception 'Stale or missing correction reason';
    end if;
    if u is null or r.mark = 'pending' then
      raise exception 'Invalid mark';
    end if;

    insert into public.workforce_days(
      account_id, employee_id, work_date, mark, mark_overridden, hours, sessions, actor, reason
    ) values (
      a, r.employee_id, d, r.mark, true, r.hours, r.sessions, u, r.reason
    )
    on conflict (account_id, employee_id, work_date) do update
    set mark = r.mark,
        mark_overridden = true,
        hours = r.hours,
        sessions = r.sessions,
        actor = u,
        reason = r.reason,
        revision = previous.revision + 1
    returning * into saved;

    insert into public.workforce_events(
      account_id, employee_id, actor, action, prior, current_row
    ) values (
      a, r.employee_id, u, 'mark', to_jsonb(previous), to_jsonb(saved)
    );
  end loop;
end;
$$;

revoke all on function
  public.workforce_reconcile_day(uuid, uuid, date, uuid, text),
  public.workforce_mark(uuid, uuid, date, jsonb)
from public, anon, authenticated;

grant execute on function
  public.workforce_reconcile_day(uuid, uuid, date, uuid, text),
  public.workforce_mark(uuid, uuid, date, jsonb)
to service_role;

-- Backfill existing unlocked automatic 'pending' rows that already have completed sessions.
-- Locks payroll_employees first to serialize cleanly with concurrent salary slip finalization.
do $$
declare
  r record;
begin
  for r in
    select distinct wd.account_id, wd.employee_id, wd.work_date
    from public.workforce_days wd
    join public.workforce_sessions ws
      on ws.account_id = wd.account_id
     and ws.employee_id = wd.employee_id
     and ws.work_date = wd.work_date
    where wd.mark = 'pending'
      and not wd.mark_overridden
      and ws.status = 'completed'
      and ws.clock_out is not null
    order by wd.account_id, wd.employee_id, wd.work_date
  loop
    perform 1
    from public.payroll_employees
    where account_id = r.account_id and id = r.employee_id
    for update;

    if not public.workforce_is_date_locked(r.account_id, r.employee_id, r.work_date) then
      perform public.workforce_reconcile_day(r.account_id, r.employee_id, r.work_date, null, null);
    end if;
  end loop;
end $$;

commit;
