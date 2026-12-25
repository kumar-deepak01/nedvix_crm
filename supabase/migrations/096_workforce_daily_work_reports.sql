-- NEDVIX CRM | Phase 2: Daily Work Reports (Additive after 095_workforce_sessions_foundation.sql)
-- Do NOT modify 095_workforce_sessions_foundation.sql.

begin;

create table if not exists public.workforce_work_reports (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.workforce_portals(account_id) on delete cascade,
  employee_id uuid not null,
  work_date date not null,
  content text not null check (char_length(btrim(content)) between 1 and 4000),
  submitted_by_type text not null default 'employee' check (submitted_by_type in ('employee', 'admin')),
  actor uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, employee_id, work_date),
  foreign key (account_id, employee_id) references public.payroll_employees(account_id, id) on delete restrict
);

create index if not exists workforce_work_reports_account_date
  on public.workforce_work_reports (account_id, work_date);

alter table public.workforce_work_reports enable row level security;
revoke all on table public.workforce_work_reports from public, anon, authenticated;
grant select, insert, update, delete on table public.workforce_work_reports to service_role;

-- Atomic employee daily work report save/update RPC.
-- Independent of self_service (works when work_reports_enabled = true).
-- Never auto-marks attendance as present; respects joining_date and issued/paid salary slip locks.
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

  if exists (
    select 1 from public.payroll_salary_slips
    where account_id = a
      and employee_id = e
      and pay_month = extract(month from v_date)
      and pay_year = extract(year from v_date)
      and status in ('issued', 'paid')
  ) then
    raise exception 'Payroll period locked';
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
end $$;

revoke all on function public.workforce_save_work_report(uuid, uuid, text, date, text)
from public, anon, authenticated;

grant execute on function public.workforce_save_work_report(uuid, uuid, text, date, text)
to service_role;

commit;



