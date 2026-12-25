-- NEDVIX CRM | Phase 1.1: Slot-Based Attendance, Automatic Checkout & Concurrency Foundation
-- Additive, backward-compatible migration after 094_payroll_whatsapp_status.sql.
-- Does NOT modify finalized payroll records or HR-approved payable hours.

begin;

create extension if not exists btree_gist;

-- 1. Extend workforce_portals with attendance mode, slot policy & optional hours policy
alter table public.workforce_portals
  add column if not exists attendance_mode text not null default 'single'
    check (attendance_mode in ('single', 'multiple')),
  add column if not exists work_reports_enabled boolean not null default true,
  add column if not exists full_day_min_hours numeric(4,2)
    check (full_day_min_hours is null or (full_day_min_hours > 0 and full_day_min_hours <= 24)),
  add column if not exists half_day_min_hours numeric(4,2)
    check (half_day_min_hours is null or (half_day_min_hours > 0 and half_day_min_hours <= 24)),
  add column if not exists slot_based_enabled boolean not null default false,
  add column if not exists slot_duration_minutes integer not null default 90
    check (slot_duration_minutes between 15 and 720),
  add column if not exists grace_period_minutes integer not null default 5
    check (grace_period_minutes between 0 and 60),
  add column if not exists auto_checkout_enabled boolean not null default true,
  add column if not exists require_work_topic boolean not null default false;

-- 2. Keep actual working hours & payable hours logically separate from HR-approved hours
alter table public.workforce_days
  add column if not exists actual_hours numeric(6,2)
    check (actual_hours is null or (actual_hours >= 0 and actual_hours <= 24)),
  add column if not exists payable_hours numeric(6,2)
    check (payable_hours is null or (payable_hours >= 0 and payable_hours <= 24));

-- 3. Individual working sessions / slots table
create table if not exists public.workforce_sessions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.workforce_portals(account_id) on delete cascade,
  employee_id uuid not null,
  work_date date not null,
  session_number integer not null default 1 check (session_number >= 1),
  work_topic text,
  clock_in timestamptz not null,
  clock_out timestamptz,
  scheduled_end_at timestamptz,
  auto_checkout_at timestamptz,
  duration_seconds numeric(12,3) check (duration_seconds is null or duration_seconds >= 0),
  payable_seconds numeric(12,3) check (payable_seconds is null or payable_seconds >= 0),
  checkout_method text check (checkout_method is null or checkout_method in ('manual', 'auto', 'admin')),
  policy_snapshot jsonb not null default '{}'::jsonb,
  source text not null default 'self' check (source in ('self', 'admin')),
  status text not null default 'active' check (status in ('active', 'completed', 'incomplete', 'cancelled')),
  checkin_idempotency_key text,
  checkout_idempotency_key text,
  notes text,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (account_id, employee_id) references public.payroll_employees(account_id, id) on delete restrict,
  check (clock_out is null or clock_out >= clock_in),
  exclude using gist (
    account_id with =,
    employee_id with =,
    tstzrange(clock_in, coalesce(clock_out, 'infinity'::timestamptz), '[)') with &&
  ) where (status = 'active' or (status = 'completed' and clock_out is not null))
);

create unique index if not exists workforce_sessions_one_active
  on public.workforce_sessions (account_id, employee_id)
  where (status = 'active' and clock_out is null);

create unique index if not exists workforce_sessions_checkin_idem
  on public.workforce_sessions (account_id, employee_id, checkin_idempotency_key)
  where (checkin_idempotency_key is not null);

create unique index if not exists workforce_sessions_checkout_idem
  on public.workforce_sessions (account_id, employee_id, checkout_idempotency_key)
  where (checkout_idempotency_key is not null);

create index if not exists workforce_sessions_emp_date
  on public.workforce_sessions (account_id, employee_id, work_date, clock_in);

create index if not exists workforce_sessions_account_date
  on public.workforce_sessions (account_id, work_date);

alter table public.workforce_sessions enable row level security;
revoke all on table public.workforce_sessions from public, anon, authenticated;
grant select, insert, update, delete on table public.workforce_sessions to service_role;

-- 4. Safe, idempotent historical backfill (handles intra-batch overlaps without aborting)
-- Never deletes or modifies HR-approved workforce_days.hours, sessions, mark, or finalized payroll slips.
do $$
declare
  wd record;
begin
  for wd in
    select
      d.account_id,
      d.employee_id,
      d.work_date,
      d.clock_in,
      d.clock_out,
      round(extract(epoch from (d.clock_out - d.clock_in))::numeric, 3) as dur_sec
    from public.workforce_days d
    join public.workforce_portals wp on wp.account_id = d.account_id
    join public.payroll_employees pe on pe.account_id = d.account_id and pe.id = d.employee_id
    where d.clock_in is not null
      and d.clock_out is not null
      and d.clock_out >= d.clock_in
      and (d.clock_out - d.clock_in) <= interval '24 hours'
    order by d.account_id, d.employee_id, d.work_date, d.clock_in
  loop
    begin
      insert into public.workforce_sessions (
        account_id,
        employee_id,
        work_date,
        session_number,
        clock_in,
        clock_out,
        duration_seconds,
        payable_seconds,
        checkout_method,
        source,
        status
      ) values (
        wd.account_id,
        wd.employee_id,
        wd.work_date,
        1,
        wd.clock_in,
        wd.clock_out,
        wd.dur_sec,
        wd.dur_sec,
        'manual',
        'self',
        'completed'
      );
    exception
      when exclusion_violation or unique_violation then
        -- Preserve historical workforce_days row untouched if overlapping/duplicate
        null;
    end;
  end loop;
end $$;

update public.workforce_days wd
set actual_hours = coalesce(wd.actual_hours, round((extract(epoch from (wd.clock_out - wd.clock_in)) / 3600.0)::numeric, 2)),
    payable_hours = coalesce(wd.payable_hours, round((extract(epoch from (wd.clock_out - wd.clock_in)) / 3600.0)::numeric, 2))
where (wd.actual_hours is null or wd.payable_hours is null)
  and wd.clock_in is not null
  and wd.clock_out is not null
  and wd.clock_out >= wd.clock_in
  and (wd.clock_out - wd.clock_in) <= interval '24 hours';

-- 5. Shared daily summary reconciliation helper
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
  v_actual_hours numeric(6,2);
  v_payable_hours numeric(6,2);
  v_valid_count integer;
  v_day public.workforce_days;
begin
  select
    min(clock_in),
    max(clock_out) filter (where clock_out is not null),
    coalesce(round((sum(duration_seconds) filter (where status = 'completed' and clock_out is not null) / 3600.0)::numeric, 2), 0),
    coalesce(round((sum(payable_seconds) filter (where status = 'completed' and clock_out is not null) / 3600.0)::numeric, 2), 0),
    count(*)::int
  into v_first_in, v_last_out, v_actual_hours, v_payable_hours, v_valid_count
  from public.workforce_sessions
  where account_id = a
    and employee_id = e
    and work_date = d
    and status <> 'cancelled';

  select * into v_day
  from public.workforce_days
  where account_id = a and employee_id = e and work_date = d
  for update;

  if not found then
    if v_valid_count = 0 then
      return null;
    end if;
    insert into public.workforce_days (
      account_id, employee_id, work_date, mark, hours, actual_hours, payable_hours, clock_in, clock_out, actor, reason
    ) values (
      a, e, d, 'pending', v_payable_hours, v_actual_hours, v_payable_hours, v_first_in, v_last_out, actor_id, reason_text
    )
    returning * into v_day;
    return v_day;
  end if;

  update public.workforce_days
  set clock_in = case when v_valid_count = 0 then null else v_first_in end,
      clock_out = case when v_valid_count = 0 then null else v_last_out end,
      actual_hours = v_actual_hours,
      payable_hours = v_payable_hours,
      hours = case
        when public.workforce_days.mark = 'pending' then v_payable_hours
        else public.workforce_days.hours
      end,
      actor = coalesce(actor_id, public.workforce_days.actor),
      reason = coalesce(reason_text, public.workforce_days.reason),
      revision = public.workforce_days.revision + 1
  where account_id = a and employee_id = e and work_date = d
  returning * into v_day;

  return v_day;
end $$;

-- 6. On-demand atomic automatic expiry reconciliation (uses original auto_checkout_at)
create or replace function public.workforce_reconcile_expired_sessions(
  a uuid,
  e uuid default null
) returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_sess public.workforce_sessions;
  v_dur_sec numeric(12,3);
  v_pay_sec numeric(12,3);
  v_cap_min numeric;
  v_count integer := 0;
begin
  -- Consistent lock order: lock payroll_employees first when scoped to one employee
  if e is not null then
    perform 1
    from public.payroll_employees
    where account_id = a and id = e
    for update;
  end if;

  for v_sess in
    select *
    from public.workforce_sessions
    where account_id = a
      and (e is null or employee_id = e)
      and status = 'active'
      and clock_out is null
      and (
        (auto_checkout_at is not null and auto_checkout_at <= v_now)
        or clock_in <= v_now - interval '24 hours'
      )
    order by employee_id asc, clock_in asc
    for update
  loop
    if exists (
      select 1 from public.payroll_salary_slips
      where account_id = a
        and employee_id = v_sess.employee_id
        and pay_month = extract(month from v_sess.work_date)
        and pay_year = extract(year from v_sess.work_date)
        and status in ('issued', 'paid')
    ) then
      update public.workforce_sessions
      set status = 'incomplete',
          notes = coalesce(notes, 'Expired in locked payroll period'),
          updated_at = v_now
      where id = v_sess.id;
      v_count := v_count + 1;
      continue;
    end if;

    if v_sess.auto_checkout_at is not null and v_sess.auto_checkout_at <= v_now then
      v_dur_sec := round(greatest(0, extract(epoch from (v_sess.auto_checkout_at - v_sess.clock_in)))::numeric, 3);
      v_cap_min := nullif((v_sess.policy_snapshot->>'slot_duration_minutes')::numeric, 0);
      if v_cap_min is not null then
        v_pay_sec := least(v_dur_sec, v_cap_min * 60);
      else
        v_pay_sec := v_dur_sec;
      end if;

      update public.workforce_sessions
      set clock_out = v_sess.auto_checkout_at,
          duration_seconds = v_dur_sec,
          payable_seconds = v_pay_sec,
          checkout_method = 'auto',
          status = 'completed',
          updated_at = v_now
      where id = v_sess.id
      returning * into v_sess;

      perform public.workforce_reconcile_day(a, v_sess.employee_id, v_sess.work_date, null, null);

      insert into public.workforce_events (account_id, employee_id, action, current_row)
      values (a, v_sess.employee_id, 'auto_out', to_jsonb(v_sess));
      v_count := v_count + 1;
    else
      -- Non-slot session open > 24h: mark incomplete for HR review so employee is not stuck
      update public.workforce_sessions
      set status = 'incomplete',
          notes = coalesce(notes, 'Session exceeded 24 hours without checkout'),
          updated_at = v_now
      where id = v_sess.id;
      v_count := v_count + 1;
    end if;
  end loop;

  return v_count;
end $$;

-- 7. Atomic slot-based check-in / check-out RPC
create or replace function public.workforce_punch_v2(
  a uuid,
  e uuid,
  h text,
  checkout boolean,
  idem_key text default null,
  p_work_topic text default null,
  target_session_id uuid default null
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_zone text;
  v_today date;
  v_joining date;
  v_portal_active boolean;
  v_self_service boolean;
  v_attendance_mode text;
  v_slot_based boolean;
  v_slot_minutes integer;
  v_grace_minutes integer;
  v_auto_checkout boolean;
  v_require_topic boolean;
  v_now timestamptz := clock_timestamp();
  v_active public.workforce_sessions;
  v_existing_idem public.workforce_sessions;
  v_day public.workforce_days;
  v_saved_session public.workforce_sessions;
  v_open_date date;
  v_count integer;
  v_completed_count integer;
  v_dur_sec numeric(12,3);
  v_pay_sec numeric(12,3);
  v_cap_min numeric;
  v_topic text := nullif(btrim(coalesce(p_work_topic, '')), '');
  v_scheduled_end timestamptz;
  v_auto_out timestamptz;
  v_policy jsonb;
begin
  select
    coalesce(nullif(btrim(to_jsonb(ac)->>'timezone'), ''), 'Asia/Kolkata'),
    pe.joining_date,
    p.active,
    p.self_service,
    coalesce(p.attendance_mode, 'single'),
    coalesce(p.slot_based_enabled, false),
    coalesce(p.slot_duration_minutes, 90),
    coalesce(p.grace_period_minutes, 5),
    coalesce(p.auto_checkout_enabled, true),
    coalesce(p.require_work_topic, false)
  into
    v_zone, v_joining, v_portal_active, v_self_service,
    v_attendance_mode, v_slot_based, v_slot_minutes,
    v_grace_minutes, v_auto_checkout, v_require_topic
  from public.accounts ac
  join public.workforce_portals p on p.account_id = ac.id
  join public.workforce_access l on l.account_id = ac.id
  join public.payroll_employees pe on pe.id = l.employee_id and pe.account_id = ac.id
  where ac.id = a
    and l.employee_id = e
    and l.enabled
    and l.session_hash = h
    and l.session_until > now()
    and pe.status = 'active'
  for update of pe;

  if v_zone is null or not v_portal_active then
    raise exception 'Session invalid or portal inactive';
  end if;

  v_today := (v_now at time zone v_zone)::date;

  if v_joining is not null and v_joining > v_today then
    raise exception 'Attendance unavailable before joining date';
  end if;

  -- Operation-specific idempotency check BEFORE reconciling or mutating
  if idem_key is not null and btrim(idem_key) <> '' then
    if checkout then
      select * into v_existing_idem
      from public.workforce_sessions
      where account_id = a and employee_id = e and checkout_idempotency_key = idem_key
      limit 1;
    else
      select * into v_existing_idem
      from public.workforce_sessions
      where account_id = a and employee_id = e and checkin_idempotency_key = idem_key
      limit 1;
    end if;

    if found then
      select * into v_day
      from public.workforce_days
      where account_id = a and employee_id = e and work_date = v_existing_idem.work_date;

      select count(*)::int into v_completed_count
      from public.workforce_sessions
      where account_id = a and employee_id = e and work_date = v_existing_idem.work_date and status = 'completed';

      return jsonb_build_object(
        'idempotent', true,
        'work_date', v_existing_idem.work_date,
        'attendance_mode', v_attendance_mode,
        'slot_based_enabled', v_slot_based,
        'self_service', v_self_service,
        'session', to_jsonb(v_existing_idem),
        'day', to_jsonb(v_day),
        'total_hours', coalesce(v_day.actual_hours, 0),
        'payable_hours', coalesce(v_day.payable_hours, 0),
        'completed_sessions_count', v_completed_count
      );
    end if;
  end if;

  -- Reconcile any expired active sessions atomically before proceeding
  perform public.workforce_reconcile_expired_sessions(a, e);

  if checkout then
    -- Bind checkout to target_session_id when supplied so delayed retries never close a newer slot
    if target_session_id is not null then
      select * into v_active
      from public.workforce_sessions
      where id = target_session_id
        and account_id = a
        and employee_id = e
      for update;

      if not found then
        raise exception 'No open check-in';
      end if;

      if v_active.status <> 'active' or v_active.clock_out is not null then
        -- If target session was already auto-closed or closed, return authoritative state idempotently if requested
        if v_active.status = 'completed' and v_active.checkout_method = 'auto' then
          select * into v_day
          from public.workforce_days
          where account_id = a and employee_id = e and work_date = v_active.work_date;

          select count(*)::int into v_completed_count
          from public.workforce_sessions
          where account_id = a and employee_id = e and work_date = v_active.work_date and status = 'completed';

          return jsonb_build_object(
            'idempotent', true,
            'work_date', v_active.work_date,
            'attendance_mode', v_attendance_mode,
            'slot_based_enabled', v_slot_based,
            'self_service', v_self_service,
            'session', to_jsonb(v_active),
            'day', to_jsonb(v_day),
            'total_hours', coalesce(v_day.actual_hours, 0),
            'payable_hours', coalesce(v_day.payable_hours, 0),
            'completed_sessions_count', v_completed_count
          );
        end if;
        raise exception 'Target session already closed or superseded';
      end if;
    else
      select * into v_active
      from public.workforce_sessions
      where account_id = a
        and employee_id = e
        and status = 'active'
        and clock_out is null
      for update;

      if not found then
        raise exception 'No open check-in';
      end if;
    end if;

    if exists (
      select 1 from public.payroll_salary_slips
      where account_id = a
        and employee_id = e
        and pay_month = extract(month from v_active.work_date)
        and pay_year = extract(year from v_active.work_date)
        and status in ('issued', 'paid')
    ) then
      raise exception 'Payroll period locked';
    end if;

    if v_now < v_active.clock_in then
      v_now := v_active.clock_in;
    end if;

    v_dur_sec := round(extract(epoch from (v_now - v_active.clock_in))::numeric, 3);
    v_cap_min := nullif((v_active.policy_snapshot->>'slot_duration_minutes')::numeric, 0);
    if v_cap_min is not null then
      v_pay_sec := least(v_dur_sec, v_cap_min * 60);
    else
      v_pay_sec := v_dur_sec;
    end if;

    update public.workforce_sessions
    set clock_out = v_now,
        duration_seconds = v_dur_sec,
        payable_seconds = v_pay_sec,
        checkout_method = 'manual',
        status = 'completed',
        checkout_idempotency_key = nullif(btrim(idem_key), ''),
        updated_at = v_now
    where id = v_active.id
    returning * into v_saved_session;

    v_day := public.workforce_reconcile_day(a, e, v_active.work_date, null, null);

    select count(*)::int into v_completed_count
    from public.workforce_sessions
    where account_id = a and employee_id = e and work_date = v_active.work_date and status = 'completed';

    insert into public.workforce_events (account_id, employee_id, action, current_row)
    values (a, e, 'out', to_jsonb(v_saved_session));

    return jsonb_build_object(
      'idempotent', false,
      'work_date', v_active.work_date,
      'attendance_mode', v_attendance_mode,
      'slot_based_enabled', v_slot_based,
      'self_service', v_self_service,
      'session', to_jsonb(v_saved_session),
      'day', to_jsonb(v_day),
      'total_hours', coalesce(v_day.actual_hours, 0),
      'payable_hours', coalesce(v_day.payable_hours, 0),
      'completed_sessions_count', v_completed_count
    );
  end if;

  -- Check-in path
  if not v_self_service then
    raise exception 'Self check-in disabled';
  end if;

  if v_slot_based and v_require_topic and v_topic is null then
    raise exception 'Work topic required';
  end if;

  if exists (
    select 1 from public.payroll_salary_slips
    where account_id = a
      and employee_id = e
      and pay_month = extract(month from v_today)
      and pay_year = extract(year from v_today)
      and status in ('issued', 'paid')
  ) then
    raise exception 'Payroll period locked';
  end if;

  select work_date into v_open_date
  from public.workforce_sessions
  where account_id = a
    and employee_id = e
    and status = 'active'
    and clock_out is null
  limit 1;

  if v_open_date is not null then
    if v_open_date < v_today then
      raise exception 'Open session from previous date: %', v_open_date;
    end if;
    raise exception 'Already checked in';
  end if;

  select count(*)::int into v_count
  from public.workforce_sessions
  where account_id = a
    and employee_id = e
    and work_date = v_today
    and status <> 'cancelled';

  if v_attendance_mode = 'single' and v_count >= 1 then
    raise exception 'Single session limit reached';
  end if;

  select * into v_day
  from public.workforce_days
  where account_id = a and employee_id = e and work_date = v_today
  for update;

  if found and v_day.mark <> 'pending' and v_attendance_mode = 'single' then
    raise exception 'Already marked by HR';
  end if;

  if v_slot_based then
    v_scheduled_end := v_now + make_interval(mins => v_slot_minutes);
    v_auto_out := case
      when v_auto_checkout then v_scheduled_end + make_interval(mins => v_grace_minutes)
      else null
    end;
    v_policy := jsonb_build_object(
      'slot_based_enabled', true,
      'slot_duration_minutes', v_slot_minutes,
      'grace_period_minutes', v_grace_minutes,
      'auto_checkout_enabled', v_auto_checkout,
      'attendance_mode', v_attendance_mode
    );
  else
    v_scheduled_end := null;
    v_auto_out := null;
    v_policy := jsonb_build_object(
      'slot_based_enabled', false,
      'attendance_mode', v_attendance_mode
    );
  end if;

  insert into public.workforce_sessions (
    account_id, employee_id, work_date, session_number, work_topic,
    clock_in, scheduled_end_at, auto_checkout_at, policy_snapshot,
    source, status, checkin_idempotency_key
  ) values (
    a, e, v_today, v_count + 1, v_topic,
    v_now, v_scheduled_end, v_auto_out, v_policy,
    'self', 'active', nullif(btrim(idem_key), '')
  )
  returning * into v_saved_session;

  v_day := public.workforce_reconcile_day(a, e, v_today, null, null);

  select count(*)::int into v_completed_count
  from public.workforce_sessions
  where account_id = a and employee_id = e and work_date = v_today and status = 'completed';

  insert into public.workforce_events (account_id, employee_id, action, current_row)
  values (a, e, 'in', to_jsonb(v_saved_session));

  return jsonb_build_object(
    'idempotent', false,
    'work_date', v_today,
    'attendance_mode', v_attendance_mode,
    'slot_based_enabled', v_slot_based,
    'self_service', v_self_service,
    'session', to_jsonb(v_saved_session),
    'day', to_jsonb(v_day),
    'total_hours', coalesce(v_day.actual_hours, 0),
    'payable_hours', coalesce(v_day.payable_hours, 0),
    'completed_sessions_count', v_completed_count
  );
end $$;

-- Legacy 4-arg wrapper for rollback compatibility
create or replace function public.workforce_punch(
  a uuid,
  e uuid,
  h text,
  checkout boolean
) returns void
language plpgsql
set search_path = ''
as $$
begin
  perform public.workforce_punch_v2(a, e, h, checkout, null, null, null);
end $$;

-- 8. Admin/HR session management RPC (org-local date validation, 24h max, reconciliation)
create or replace function public.workforce_admin_session(
  a uuid,
  u uuid,
  e uuid,
  op text,
  d date,
  p_session_id uuid default null,
  p_clock_in timestamptz default null,
  p_clock_out timestamptz default null,
  p_reason text default null,
  p_work_topic text default null
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_zone text;
  v_today date;
  v_joining date;
  v_now timestamptz := clock_timestamp();
  v_sess public.workforce_sessions;
  v_day public.workforce_days;
  v_dur_sec numeric(12,3);
  v_pay_sec numeric(12,3);
  v_cap_min numeric;
  v_slot_based boolean;
  v_slot_minutes integer;
  v_count integer;
  v_work_date date;
begin
  if u is null or nullif(btrim(p_reason), '') is null then
    raise exception 'Missing correction reason';
  end if;

  select
    coalesce(nullif(btrim(to_jsonb(ac)->>'timezone'), ''), 'Asia/Kolkata'),
    coalesce(p.slot_based_enabled, false),
    coalesce(p.slot_duration_minutes, 90)
  into v_zone, v_slot_based, v_slot_minutes
  from public.accounts ac
  join public.workforce_portals p on p.account_id = ac.id
  where ac.id = a and p.active
  for share of p;

  if v_zone is null then
    raise exception 'Portal inactive';
  end if;

  v_today := (v_now at time zone v_zone)::date;

  select joining_date into v_joining
  from public.payroll_employees
  where id = e and account_id = a and status = 'active'
  for update;

  if not found then
    raise exception 'Employee not eligible';
  end if;

  if op = 'add' then
    if p_clock_in is null or p_clock_out is null or p_clock_out < p_clock_in then
      raise exception 'Invalid session timestamps';
    end if;
    if p_clock_in > v_now or p_clock_out > v_now then
      raise exception 'Future timestamps not allowed';
    end if;
    if (p_clock_out - p_clock_in) > interval '24 hours' then
      raise exception 'Session exceeds 24 hours maximum';
    end if;

    v_work_date := (p_clock_in at time zone v_zone)::date;
    if v_work_date > v_today or (v_joining is not null and v_work_date < v_joining) then
      raise exception 'Invalid session date';
    end if;

    if exists (
      select 1 from public.payroll_salary_slips
      where account_id = a and employee_id = e
        and pay_month = extract(month from v_work_date) and pay_year = extract(year from v_work_date)
        and status in ('issued', 'paid')
    ) then
      raise exception 'Payroll period locked';
    end if;

    select coalesce(max(session_number), 0) + 1 into v_count
    from public.workforce_sessions
    where account_id = a and employee_id = e and work_date = v_work_date;

    v_dur_sec := round(extract(epoch from (p_clock_out - p_clock_in))::numeric, 3);
    v_pay_sec := case when v_slot_based then least(v_dur_sec, v_slot_minutes * 60) else v_dur_sec end;

    insert into public.workforce_sessions (
      account_id, employee_id, work_date, session_number, work_topic,
      clock_in, clock_out, duration_seconds, payable_seconds,
      checkout_method, source, status, notes, created_by, updated_by
    ) values (
      a, e, v_work_date, v_count, nullif(btrim(coalesce(p_work_topic, '')), ''),
      p_clock_in, p_clock_out, v_dur_sec, v_pay_sec,
      'admin', 'admin', 'completed', p_reason, u, u
    ) returning * into v_sess;
  elsif op = 'close' then
    select * into v_sess
    from public.workforce_sessions
    where id = p_session_id and account_id = a and employee_id = e and status in ('active', 'incomplete')
    for update;

    if not found then
      raise exception 'Active session not found';
    end if;

    v_work_date := v_sess.work_date;
    if exists (
      select 1 from public.payroll_salary_slips
      where account_id = a and employee_id = e
        and pay_month = extract(month from v_work_date) and pay_year = extract(year from v_work_date)
        and status in ('issued', 'paid')
    ) then
      raise exception 'Payroll period locked';
    end if;

    if p_clock_out is null or p_clock_out < v_sess.clock_in or p_clock_out > v_now then
      raise exception 'Invalid checkout time';
    end if;
    if (p_clock_out - v_sess.clock_in) > interval '24 hours' then
      raise exception 'Session exceeds 24 hours maximum';
    end if;

    v_dur_sec := round(extract(epoch from (p_clock_out - v_sess.clock_in))::numeric, 3);
    v_cap_min := nullif((v_sess.policy_snapshot->>'slot_duration_minutes')::numeric, 0);
    v_pay_sec := case when v_cap_min is not null then least(v_dur_sec, v_cap_min * 60) else v_dur_sec end;

    update public.workforce_sessions
    set clock_out = p_clock_out,
        duration_seconds = v_dur_sec,
        payable_seconds = v_pay_sec,
        checkout_method = 'admin',
        status = 'completed',
        notes = p_reason,
        updated_by = u,
        updated_at = v_now
    where id = v_sess.id
    returning * into v_sess;
  elsif op = 'cancel' then
    select * into v_sess
    from public.workforce_sessions
    where id = p_session_id and account_id = a and employee_id = e and status <> 'cancelled'
    for update;

    if not found then
      raise exception 'Session not found';
    end if;

    v_work_date := v_sess.work_date;
    if exists (
      select 1 from public.payroll_salary_slips
      where account_id = a and employee_id = e
        and pay_month = extract(month from v_work_date) and pay_year = extract(year from v_work_date)
        and status in ('issued', 'paid')
    ) then
      raise exception 'Payroll period locked';
    end if;

    update public.workforce_sessions
    set status = 'cancelled',
        notes = p_reason,
        updated_by = u,
        updated_at = v_now
    where id = v_sess.id
    returning * into v_sess;
  else
    raise exception 'Unsupported session op';
  end if;

  v_day := public.workforce_reconcile_day(a, e, v_work_date, u, p_reason);

  insert into public.workforce_events (account_id, employee_id, actor, action, current_row)
  values (a, e, u, 'session_' || op, to_jsonb(v_sess));

  return jsonb_build_object(
    'session', to_jsonb(v_sess),
    'day', to_jsonb(v_day),
    'total_hours', coalesce(v_day.actual_hours, 0),
    'payable_hours', coalesce(v_day.payable_hours, 0)
  );
end $$;

-- 9. Atomic salary slip finalization with attendance lock & drift check
create or replace function public.workforce_insert_slip_checked(
  a uuid,
  e uuid,
  m text,
  p_expected_rev_sum bigint,
  p_expected_sess_count integer,
  p_slip jsonb
) returns public.payroll_salary_slips
language plpgsql
set search_path = ''
as $$
declare
  v_rev_sum bigint;
  v_sess_count integer;
  v_start date := (m || '-01')::date;
  v_end date := (date_trunc('month', (m || '-01')::date) + interval '1 month - 1 day')::date;
  v_slip public.payroll_salary_slips;
begin
  perform 1
  from public.payroll_employees
  where account_id = a and id = e and status = 'active'
  for update;

  if not found then
    raise exception 'Employee not eligible';
  end if;

  perform public.workforce_reconcile_expired_sessions(a, e);

  select coalesce(sum(revision), 0)::bigint into v_rev_sum
  from public.workforce_days
  where account_id = a and employee_id = e and work_date between v_start and v_end;

  select count(*)::int into v_sess_count
  from public.workforce_sessions
  where account_id = a and employee_id = e and work_date between v_start and v_end and status <> 'cancelled';

  if v_rev_sum is distinct from p_expected_rev_sum or v_sess_count is distinct from p_expected_sess_count then
    raise exception 'Attendance changed concurrently';
  end if;

  insert into public.payroll_salary_slips (
    account_id, employee_id, slip_number, idempotency_key, pay_month, pay_year,
    issue_date, working_days, paid_days, lwp_days, overtime_hours,
    salary_type, rate_used, hours_worked, sessions_count, half_days, paid_leave_days,
    commission_amount, overtime_amount, advance_deduction,
    gross_earnings, total_deductions, net_pay, status,
    payment_method, payment_date, payment_reference, notes,
    employee_snapshot, branding_snapshot, issued_at, created_by, updated_by
  )
  select
    a,
    e,
    p_slip->>'slip_number',
    nullif(p_slip->>'idempotency_key', ''),
    (p_slip->>'pay_month')::integer,
    (p_slip->>'pay_year')::integer,
    (p_slip->>'issue_date')::date,
    (p_slip->>'working_days')::numeric,
    (p_slip->>'paid_days')::numeric,
    (p_slip->>'lwp_days')::numeric,
    (p_slip->>'overtime_hours')::numeric,
    p_slip->>'salary_type',
    (p_slip->>'rate_used')::numeric,
    (p_slip->>'hours_worked')::numeric,
    (p_slip->>'sessions_count')::integer,
    (p_slip->>'half_days')::numeric,
    (p_slip->>'paid_leave_days')::numeric,
    (p_slip->>'commission_amount')::numeric,
    (p_slip->>'overtime_amount')::numeric,
    (p_slip->>'advance_deduction')::numeric,
    (p_slip->>'gross_earnings')::numeric,
    (p_slip->>'total_deductions')::numeric,
    (p_slip->>'net_pay')::numeric,
    p_slip->>'status',
    p_slip->>'payment_method',
    nullif(p_slip->>'payment_date', '')::date,
    nullif(p_slip->>'payment_reference', ''),
    nullif(p_slip->>'notes', ''),
    coalesce(p_slip->'employee_snapshot', '{}'::jsonb),
    coalesce(p_slip->'branding_snapshot', '{}'::jsonb),
    nullif(p_slip->>'issued_at', '')::timestamptz,
    nullif(p_slip->>'created_by', '')::uuid,
    nullif(p_slip->>'updated_by', '')::uuid
  returning * into v_slip;

  return v_slip;
end $$;

revoke all on function
  public.workforce_reconcile_day(uuid, uuid, date, uuid, text),
  public.workforce_reconcile_expired_sessions(uuid, uuid),
  public.workforce_punch_v2(uuid, uuid, text, boolean, text, text, uuid),
  public.workforce_punch(uuid, uuid, text, boolean),
  public.workforce_admin_session(uuid, uuid, uuid, text, date, uuid, timestamptz, timestamptz, text, text),
  public.workforce_insert_slip_checked(uuid, uuid, text, bigint, integer, jsonb)
from public, anon, authenticated;

grant execute on function
  public.workforce_reconcile_day(uuid, uuid, date, uuid, text),
  public.workforce_reconcile_expired_sessions(uuid, uuid),
  public.workforce_punch_v2(uuid, uuid, text, boolean, text, text, uuid),
  public.workforce_punch(uuid, uuid, text, boolean),
  public.workforce_admin_session(uuid, uuid, uuid, text, date, uuid, timestamptz, timestamptz, text, text),
  public.workforce_insert_slip_checked(uuid, uuid, text, bigint, integer, jsonb)
to service_role;

commit;
