-- 097_workforce_slot_reports_and_period_locks.sql
-- Additive migration:
-- 1. Per-slot work report fields on workforce_sessions + workforce_save_slot_report RPC
-- 2. Partial/mid-month payroll lock coverage (period_start, period_end, workforce_is_date_locked)
--    so mid-month slips (e.g. issue_date = 2026-12-24) protect dates <= issue_date without blocking subsequent dates.

begin;

alter table public.workforce_sessions
  add column if not exists work_report text
    check (work_report is null or char_length(btrim(work_report)) between 1 and 4000);

alter table public.workforce_sessions
  add column if not exists work_report_updated_at timestamptz;

alter table public.payroll_salary_slips
  add column if not exists period_start date;

alter table public.payroll_salary_slips
  add column if not exists period_end date;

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
      and s.pay_month = extract(month from d)
      and s.pay_year = extract(year from d)
      and s.status in ('issued', 'paid')
      and d <= coalesce(
        s.period_end,
        case
          when s.issue_date < (make_date(s.pay_year, s.pay_month, 1) + interval '1 month - 1 day')::date
            then s.issue_date
          else (make_date(s.pay_year, s.pay_month, 1) + interval '1 month - 1 day')::date
        end
      )
  );
$$;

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
  v_now timestamptz := now();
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
    and l.session_until > v_now
    and pe.status = 'active'
    and p.active;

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

  if public.workforce_is_date_locked(a, e, v_sess.work_date) then
    raise exception 'Payroll period locked';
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

-- Update workforce_punch_v2 to use workforce_is_date_locked(a, e, date)
-- while preserving all existing Phase 1.1 slot, grace, and concurrency semantics.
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
  v_portal public.workforce_portals;
  v_emp public.payroll_employees;
  v_tz text;
  v_now timestamptz := now();
  v_today date;
  v_active public.workforce_sessions;
  v_open_date date;
  v_saved public.workforce_sessions;
  v_day public.workforce_days;
  v_next_num int;
  v_dur_sec numeric(12,3);
  v_pay_sec numeric(12,3);
  v_cap_min numeric;
  v_sched_end timestamptz;
  v_auto_at timestamptz;
  v_topic text := nullif(btrim(coalesce(p_work_topic, '')), '');
  v_slot_based boolean;
  v_require_topic boolean;
  v_auto_enabled boolean;
  v_slot_min int;
  v_grace_min int;
  v_existing_idem public.workforce_sessions;
  v_snapshot jsonb;
begin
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
    and l.session_until > v_now
    and pe.status = 'active'
    and p.active
    and p.self_service
  for update of pe;

  if not found then
    raise exception 'Self check-in disabled or unauthorized';
  end if;

  select * into v_emp from public.payroll_employees where account_id = a and id = e;
  v_tz := 'Asia/Kolkata';
  v_today := (v_now at time zone v_tz)::date;

  if v_emp.joining_date is not null and v_emp.joining_date > v_today then
    raise exception 'Before joining date';
  end if;

  if idem_key is not null then
    select * into v_existing_idem
    from public.workforce_sessions
    where account_id = a
      and employee_id = e
      and idempotency_key = idem_key
    limit 1;
    if found then
      select * into v_day
      from public.workforce_days
      where account_id = a and employee_id = e and work_date = v_existing_idem.work_date;
      return jsonb_build_object(
        'session', to_jsonb(v_existing_idem),
        'day', to_jsonb(v_day),
        'idempotent_replay', true
      );
    end if;
  end if;

  perform public.workforce_reconcile_expired_sessions(a, e);

  if checkout then
    if target_session_id is not null then
      select * into v_active
      from public.workforce_sessions
      where account_id = a
        and employee_id = e
        and id = target_session_id
        and status = 'active'
        and clock_out is null
      for update;
      if not found then
        if exists (
          select 1 from public.workforce_sessions
          where account_id = a and employee_id = e and id = target_session_id
        ) then
          raise exception 'Target session already closed or superseded';
        end if;
        raise exception 'No open check-in';
      end if;
    else
      select * into v_active
      from public.workforce_sessions
      where account_id = a
        and employee_id = e
        and status = 'active'
        and clock_out is null
      order by clock_in desc
      limit 1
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
    if coalesce((v_active.policy_snapshot->>'slot_based_enabled')::boolean, false) and v_cap_min is not null then
      v_pay_sec := least(v_dur_sec, round((v_cap_min * 60.0)::numeric, 3));
    else
      v_pay_sec := v_dur_sec;
    end if;

    update public.workforce_sessions
    set clock_out = v_now,
        duration_seconds = v_dur_sec,
        payable_seconds = v_pay_sec,
        status = 'completed',
        checkout_method = 'manual',
        checkout_idempotency_key = coalesce(idem_key, checkout_idempotency_key),
        updated_at = v_now
    where id = v_active.id
    returning * into v_saved;

    perform public.workforce_sync_day_from_sessions(a, e, v_saved.work_date, null, 'session_out');

    select * into v_day
    from public.workforce_days
    where account_id = a and employee_id = e and work_date = v_saved.work_date;

    insert into public.workforce_events(
      account_id, employee_id, actor, action, prior, current_row
    ) values (
      a, e, null, 'out', to_jsonb(v_active), to_jsonb(v_saved)
    );

    return jsonb_build_object('session', to_jsonb(v_saved), 'day', to_jsonb(v_day));
  end if;

  -- Check-in path
  v_slot_based := coalesce(v_portal.slot_based_enabled, false);
  v_require_topic := coalesce(v_portal.require_work_topic, false);
  v_auto_enabled := coalesce(v_portal.auto_checkout_enabled, true);
  v_slot_min := coalesce(v_portal.slot_duration_minutes, 90);
  v_grace_min := coalesce(v_portal.grace_period_minutes, 5);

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
  order by clock_in desc
  limit 1;

  if found then
    if v_open_date <> v_today then
      raise exception 'Open session from previous date: %', v_open_date;
    end if;
    raise exception 'Already checked in';
  end if;

  if coalesce(v_portal.attendance_mode, 'single') = 'single' then
    if exists (
      select 1 from public.workforce_sessions
      where account_id = a
        and employee_id = e
        and work_date = v_today
        and status in ('active', 'completed', 'incomplete')
    ) then
      raise exception 'Single session limit reached';
    end if;
  end if;

  select coalesce(max(session_number), 0) + 1 into v_next_num
  from public.workforce_sessions
  where account_id = a and employee_id = e and work_date = v_today;

  if v_slot_based then
    v_sched_end := v_now + make_interval(mins => v_slot_min);
    if v_auto_enabled then
      v_auto_at := v_sched_end + make_interval(mins => v_grace_min);
    end if;
  end if;

  v_snapshot := jsonb_build_object(
    'slot_based_enabled', v_slot_based,
    'slot_duration_minutes', v_slot_min,
    'grace_period_minutes', v_grace_min,
    'auto_checkout_enabled', v_auto_enabled,
    'require_work_topic', v_require_topic,
    'attendance_mode', coalesce(v_portal.attendance_mode, 'single')
  );

  insert into public.workforce_sessions (
    account_id, employee_id, work_date, session_number, work_topic,
    clock_in, scheduled_end_at, auto_checkout_at, status, source,
    policy_snapshot, idempotency_key
  ) values (
    a, e, v_today, v_next_num, v_topic,
    v_now, v_sched_end, v_auto_at, 'active', 'self',
    v_snapshot, idem_key
  )
  returning * into v_saved;

  perform public.workforce_sync_day_from_sessions(a, e, v_today, null, 'session_in');

  select * into v_day
  from public.workforce_days
  where account_id = a and employee_id = e and work_date = v_today;

  insert into public.workforce_events(
    account_id, employee_id, actor, action, current_row
  ) values (
    a, e, null, 'in', to_jsonb(v_saved)
  );

  return jsonb_build_object('session', to_jsonb(v_saved), 'day', to_jsonb(v_day));
end;
$$;

-- Update workforce_save_work_report to use workforce_is_date_locked(a, e, v_target_date)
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
  v_portal public.workforce_portals;
  v_emp public.payroll_employees;
  v_now timestamptz := now();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_target_date date := coalesce(p_date, (now() at time zone 'Asia/Kolkata')::date);
  v_clean text := nullif(btrim(coalesce(p_content, '')), '');
  v_saved public.workforce_work_reports;
begin
  if v_clean is null then
    raise exception 'Work report cannot be empty';
  end if;
  if char_length(v_clean) > 4000 then
    raise exception 'Work report exceeds 4000 characters';
  end if;
  if v_target_date > v_today then
    raise exception 'Future work report not allowed';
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
    and l.session_until > v_now
    and pe.status = 'active'
    and p.active;

  if not found then
    raise exception 'Access denied';
  end if;

  if not coalesce(v_portal.work_reports_enabled, true) then
    raise exception 'Work reports disabled';
  end if;

  select * into v_emp from public.payroll_employees where account_id = a and id = e;
  if v_emp.joining_date is not null and v_target_date < v_emp.joining_date then
    raise exception 'Work report unavailable before joining date';
  end if;

  if public.workforce_is_date_locked(a, e, v_target_date) then
    raise exception 'Payroll period locked';
  end if;

  insert into public.workforce_work_reports (
    account_id, employee_id, work_date, content, submitted_by_type, submitted_by_id, updated_at
  ) values (
    a, e, v_target_date, v_clean, 'employee', e, v_now
  )
  on conflict (account_id, employee_id, work_date) do update
  set content = excluded.content,
      updated_at = v_now
  returning * into v_saved;

  insert into public.workforce_events(
    account_id, employee_id, actor, action, current_row
  ) values (
    a, e, null, 'work_report', to_jsonb(v_saved)
  );

  return jsonb_build_object('report', to_jsonb(v_saved));
end;
$$;

revoke all on function public.workforce_is_date_locked(uuid,uuid,date) from public, anon, authenticated;
grant execute on function public.workforce_is_date_locked(uuid,uuid,date) to service_role;

revoke all on function public.workforce_save_slot_report(uuid,uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.workforce_save_slot_report(uuid,uuid,text,uuid,text) to service_role;

commit;
