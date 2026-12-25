-- 097_workforce_slot_reports_and_period_locks.sql
-- Additive, concurrency-safe migration after 096_workforce_daily_work_reports.sql:
-- 1. Per-slot work reports on workforce_sessions + workforce_save_slot_report RPC
-- 2. Authoritative payroll coverage dates (period_start, period_end) on payroll_salary_slips:
--    - NOT VALID constraint requiring period_start & period_end for all newly finalized (issued/paid) slips
--      while preserving existing legacy records until their coverage is assigned via SQL
--    - GiST exclusion constraint preventing overlapping coverage across BOTH new slips and legacy slips
--      (legacy NULL-coverage slips default to their full pay_month/pay_year range inside the exclusion index)
--    - Draft slips do not lock dates and do not conflict with finalized slips
-- 3. Payroll cycle configuration columns on billing_settings
-- 4. workforce_is_date_locked(a, e, d) checking authoritative coverage (never inferring from issue_date/payment_date)
-- 5. All attendance mutation & expiry RPCs updated to use workforce_is_date_locked while preserving
--    100% of safeguards from migrations 093, 095, and 096.

begin;

create extension if not exists btree_gist;

-- 1. Per-slot work reports on workforce_sessions
alter table public.workforce_sessions
  add column if not exists work_report text
    check (work_report is null or char_length(btrim(work_report)) between 1 and 4000);

alter table public.workforce_sessions
  add column if not exists work_report_updated_at timestamptz;

-- 2. Authoritative payroll coverage dates & overlap exclusion on payroll_salary_slips
alter table public.payroll_salary_slips
  add column if not exists period_start date;

alter table public.payroll_salary_slips
  add column if not exists period_end date;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'payroll_slips_valid_coverage'
  ) then
    alter table public.payroll_salary_slips
      add constraint payroll_slips_valid_coverage
      check (period_start is null or period_end is null or period_start <= period_end);
  end if;
end $$;

-- Require both period_start and period_end for every newly inserted/updated finalized slip
-- without invalidating existing legacy rows (SAL-1001, SAL-1002, etc.) prior to SQL backfill.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'payroll_slips_finalized_require_coverage'
  ) then
    alter table public.payroll_salary_slips
      add constraint payroll_slips_finalized_require_coverage
      check (
        status not in ('issued', 'paid')
        or (period_start is not null and period_end is not null)
      ) not valid;
  end if;
end $$;

drop index if exists public.idx_payroll_slips_unique_active_period;
drop index if exists public.idx_payroll_slips_legacy_unique_period;

-- Prevent overlapping finalized coverage across both scoped slips and legacy unscoped slips.
-- Uses strictly IMMUTABLE expressions so PostgreSQL GiST exclusion works reliably.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'payroll_slips_no_overlapping_coverage'
  ) then
    alter table public.payroll_salary_slips
      add constraint payroll_slips_no_overlapping_coverage
      exclude using gist (
        account_id with =,
        employee_id with =,
        daterange(
          coalesce(period_start, make_date(pay_year, pay_month, 1)),
          coalesce(
            period_end,
            make_date(
              case when pay_month = 12 then pay_year + 1 else pay_year end,
              case when pay_month = 12 then 1 else pay_month + 1 end,
              1
            ) - 1
          ),
          '[]'
        ) with &&
      )
      where (status in ('issued', 'paid'));
  end if;
end $$;

-- 3. Payroll cycle configuration on billing_settings
alter table public.billing_settings
  add column if not exists payroll_cycle_type text not null default 'monthly'
    check (payroll_cycle_type in ('monthly', 'weekly', 'biweekly_15', 'every_10_days', 'flexible'));

alter table public.billing_settings
  add column if not exists payroll_cycle_anchor_date date;

alter table public.billing_settings
  add column if not exists payroll_payment_day_offset integer not null default 0
    check (payroll_payment_day_offset between 0 and 31);

-- 4. Authoritative date-lock helper (never infers from issue_date or payment_date)
create or replace function public.workforce_is_date_locked(
  a uuid,
  e uuid,
  d date
) returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.payroll_salary_slips s
    where s.account_id = a
      and s.employee_id = e
      and s.status in ('issued', 'paid')
      and (
        (s.period_start is not null and s.period_end is not null and d between s.period_start and s.period_end)
        or
        ((s.period_start is null or s.period_end is null)
          and s.pay_month = extract(month from d)
          and s.pay_year = extract(year from d))
      )
  );
$$;

-- 5. Per-slot work report RPC (independent of payroll locks when work_reports_enabled = true)
create or replace function public.workforce_save_slot_report(
  a uuid,
  e uuid,
  h text,
  p_session_id uuid,
  p_report text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_portal public.workforce_portals;
  v_sess public.workforce_sessions;
  v_clean text := nullif(btrim(coalesce(p_report, '')), '');
  v_now timestamptz := clock_timestamp();
begin
  if v_clean is null then
    raise exception 'Work report cannot be empty';
  end if;
  if char_length(v_clean) > 4000 then
    raise exception 'Work report exceeds 4000 characters';
  end if;

  select p.* into v_portal
  from public.workforce_portals p
  join public.workforce_access l
    on l.account_id = p.account_id
  join public.payroll_employees pe
    on pe.account_id = p.account_id
   and pe.id = l.employee_id
  where p.account_id = a
    and l.employee_id = e
    and l.enabled
    and l.session_hash = h
    and l.session_until > now()
    and pe.status = 'active'
    and p.active
  for update of pe;

  if not found then
    raise exception 'Access denied';
  end if;

  if not coalesce(v_portal.work_reports_enabled, true) then
    raise exception 'Work reports disabled';
  end if;

  select * into v_sess
  from public.workforce_sessions
  where account_id = a
    and employee_id = e
    and id = p_session_id
    and status <> 'cancelled'
  for update;

  if not found then
    raise exception 'Session not found';
  end if;

  update public.workforce_sessions
  set work_report = v_clean,
      work_report_updated_at = v_now,
      updated_at = v_now
  where id = v_sess.id
  returning * into v_sess;

  insert into public.workforce_events(
    account_id, employee_id, actor, action, current_row
  ) values (
    a, e, null, 'slot_report', to_jsonb(v_sess)
  );

  return jsonb_build_object('session', to_jsonb(v_sess));
end;
$$;

-- 6. Daily work report RPC (preserves 096 verbatim, allowing independent editing across payroll locks)
create or replace function public.workforce_save_work_report(
  a uuid,
  e uuid,
  h text,
  p_date date default null,
  p_content text default null
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_zone text;
  v_today date;
  v_joining date;
  v_portal_active boolean;
  v_reports_enabled boolean;
  v_now timestamptz := clock_timestamp();
  v_date date;
  v_content text := btrim(coalesce(p_content, ''));
  v_report public.workforce_work_reports;
begin
  if char_length(v_content) = 0 then
    raise exception 'Work report cannot be empty';
  end if;
  if char_length(v_content) > 4000 then
    raise exception 'Work report exceeds 4000 characters';
  end if;

  select
    coalesce(nullif(btrim(to_jsonb(ac)->>'timezone'), ''), 'Asia/Kolkata'),
    pe.joining_date,
    p.active,
    coalesce(p.work_reports_enabled, true)
  into v_zone, v_joining, v_portal_active, v_reports_enabled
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

  if not v_reports_enabled then
    raise exception 'Work reports disabled';
  end if;

  v_today := (v_now at time zone v_zone)::date;
  v_date := coalesce(p_date, v_today);

  if v_date > v_today then
    raise exception 'Future work report not allowed';
  end if;

  if v_joining is not null and v_date < v_joining then
    raise exception 'Work report unavailable before joining date';
  end if;

  insert into public.workforce_work_reports (
    account_id, employee_id, work_date, content, submitted_by_type, actor, created_at, updated_at
  ) values (
    a, e, v_date, v_content, 'employee', null, v_now, v_now
  )
  on conflict (account_id, employee_id, work_date) do update
    set content = v_content,
        submitted_by_type = 'employee',
        actor = null,
        updated_at = v_now
  returning * into v_report;

  insert into public.workforce_events (account_id, employee_id, action, current_row)
  values (a, e, 'work_report', to_jsonb(v_report));

  return jsonb_build_object('report', to_jsonb(v_report));
end;
$$;

-- 7. Automatic expiry reconciliation (preserves 095 verbatim, using workforce_is_date_locked)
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
    if public.workforce_is_date_locked(a, v_sess.employee_id, v_sess.work_date) then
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
      update public.workforce_sessions
      set status = 'incomplete',
          notes = coalesce(notes, 'Session exceeded 24 hours without checkout'),
          updated_at = v_now
      where id = v_sess.id;
      v_count := v_count + 1;
    end if;
  end loop;

  return v_count;
end;
$$;

-- 8. Employee check-in / check-out RPC (preserves 095 verbatim, using workforce_is_date_locked)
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

  perform public.workforce_reconcile_expired_sessions(a, e);

  if checkout then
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

    if public.workforce_is_date_locked(a, e, v_active.work_date) then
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

  if not v_self_service then
    raise exception 'Self check-in disabled';
  end if;

  if v_slot_based and v_require_topic and v_topic is null then
    raise exception 'Work topic required';
  end if;

  if public.workforce_is_date_locked(a, e, v_today) then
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
end;
$$;

-- 9. Admin/HR session management RPC (preserves 095 verbatim, using workforce_is_date_locked)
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

    if public.workforce_is_date_locked(a, e, v_work_date) then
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
    if public.workforce_is_date_locked(a, e, v_work_date) then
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
    if public.workforce_is_date_locked(a, e, v_work_date) then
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
end;
$$;

-- 10. Manual & bulk attendance RPC (preserves 093 verbatim, using workforce_is_date_locked)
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
      account_id, employee_id, work_date, mark, hours, sessions, actor, reason
    ) values (
      a, r.employee_id, d, r.mark, r.hours, r.sessions, u, r.reason
    )
    on conflict (account_id, employee_id, work_date) do update
    set mark = r.mark,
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

-- 11. Atomic salary slip finalization (preserves 095 columns & drift check, enforcing period coverage)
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
  v_p_start date := nullif(p_slip->>'period_start', '')::date;
  v_p_end date := nullif(p_slip->>'period_end', '')::date;
  v_status text := coalesce(nullif(p_slip->>'status', ''), 'issued');
  v_eff_start date;
  v_eff_end date;
  v_slip public.payroll_salary_slips;
begin
  if v_status in ('issued', 'paid') and (v_p_start is null or v_p_end is null) then
    raise exception 'Coverage period_start and period_end are required for finalized salary slips';
  end if;
  if v_p_start is not null and v_p_end is not null and v_p_start > v_p_end then
    raise exception 'Invalid coverage period';
  end if;

  v_eff_start := coalesce(v_p_start, v_start);
  v_eff_end := coalesce(v_p_end, v_end);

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
  where account_id = a and employee_id = e and work_date between v_eff_start and v_eff_end;

  select count(*)::int into v_sess_count
  from public.workforce_sessions
  where account_id = a and employee_id = e and work_date between v_eff_start and v_eff_end and status <> 'cancelled';

  if v_rev_sum is distinct from p_expected_rev_sum or v_sess_count is distinct from p_expected_sess_count then
    raise exception 'Attendance changed concurrently';
  end if;

  insert into public.payroll_salary_slips (
    account_id, employee_id, slip_number, idempotency_key, pay_month, pay_year,
    issue_date, period_start, period_end,
    working_days, paid_days, lwp_days, overtime_hours,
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
    v_p_start,
    v_p_end,
    (p_slip->>'working_days')::numeric,
    (p_slip->>'paid_days')::numeric,
    (p_slip->>'lwp_days')::numeric,
    coalesce((p_slip->>'overtime_hours')::numeric, 0),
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
    v_status,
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
end;
$$;

revoke all on function
  public.workforce_is_date_locked(uuid, uuid, date),
  public.workforce_save_slot_report(uuid, uuid, text, uuid, text),
  public.workforce_save_work_report(uuid, uuid, text, date, text),
  public.workforce_reconcile_expired_sessions(uuid, uuid),
  public.workforce_punch_v2(uuid, uuid, text, boolean, text, text, uuid),
  public.workforce_admin_session(uuid, uuid, uuid, text, date, uuid, timestamptz, timestamptz, text, text),
  public.workforce_mark(uuid, uuid, date, jsonb),
  public.workforce_insert_slip_checked(uuid, uuid, text, bigint, integer, jsonb)
from public, anon, authenticated;

grant execute on function
  public.workforce_is_date_locked(uuid, uuid, date),
  public.workforce_save_slot_report(uuid, uuid, text, uuid, text),
  public.workforce_save_work_report(uuid, uuid, text, date, text),
  public.workforce_reconcile_expired_sessions(uuid, uuid),
  public.workforce_punch_v2(uuid, uuid, text, boolean, text, text, uuid),
  public.workforce_admin_session(uuid, uuid, uuid, text, date, uuid, timestamptz, timestamptz, text, text),
  public.workforce_mark(uuid, uuid, date, jsonb),
  public.workforce_insert_slip_checked(uuid, uuid, text, bigint, integer, jsonb)
to service_role;

commit;
