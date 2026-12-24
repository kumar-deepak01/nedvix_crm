-- NEDVIX CRM | Apply after 092 from c7e47cd. No attendance data changes.
-- Reads an optional account timezone, defaulting to Asia/Kolkata.
begin;
do $check$
begin
  if to_regprocedure('public.workforce_mark(uuid,uuid,date,jsonb)') is null
     or to_regprocedure('public.workforce_punch(uuid,uuid,text,boolean)') is null then
    raise exception 'Missing Workforce functions. Verify project and 092.';
  end if;
end
$check$;

create or replace function public.workforce_mark(a uuid,u uuid,d date,changes jsonb) returns void language plpgsql set search_path='' as $$
declare r record; previous public.workforce_days; saved public.workforce_days; zone_name text;
begin
 select coalesce(nullif(btrim(to_jsonb(ac)->>'timezone'),''),'Asia/Kolkata') into zone_name from public.accounts ac join public.workforce_portals p on ac.id=p.account_id where ac.id=a and p.active for share of p;
 if zone_name is null or d>(now() at time zone zone_name)::date or jsonb_array_length(changes) not between 1 and 200 then raise exception 'Invalid day';end if;
 for r in select * from jsonb_to_recordset(changes) x(employee_id uuid,mark text,revision integer,hours numeric,sessions integer,reason text) order by employee_id loop
  perform 1 from public.payroll_employees where id=r.employee_id and account_id=a and status='active' and (joining_date is null or joining_date<=d) for update;
  if not found then raise exception 'Employee not eligible';end if;
  if exists(select 1 from public.payroll_salary_slips where account_id=a and employee_id=r.employee_id and pay_month=extract(month from d) and pay_year=extract(year from d) and status in ('issued','paid')) then raise exception 'Issued period';end if;
  select * into previous from public.workforce_days where account_id=a and employee_id=r.employee_id and work_date=d for update;
  if r.revision is distinct from coalesce(previous.revision,0) or (previous.revision is not null and nullif(trim(r.reason),'') is null) then raise exception 'Stale or missing correction reason';end if;
  if u is null or r.mark='pending' then raise exception 'Invalid mark'; end if;
  insert into public.workforce_days(account_id,employee_id,work_date,mark,hours,sessions,actor,reason)
  values(a,r.employee_id,d,r.mark,r.hours,r.sessions,u,r.reason)
  on conflict(account_id,employee_id,work_date) do update set mark=r.mark,hours=r.hours,sessions=r.sessions,actor=u,reason=r.reason,revision=previous.revision+1 returning * into saved;
  insert into public.workforce_events(account_id,employee_id,actor,action,prior,current_row) values(a,r.employee_id,u,'mark',to_jsonb(previous),to_jsonb(saved));
 end loop;
end $$;
create or replace function public.workforce_punch(a uuid,e uuid,h text,checkout boolean) returns void language plpgsql set search_path='' as $$
declare d date;
begin
 select (now() at time zone coalesce(nullif(btrim(to_jsonb(ac)->>'timezone'),''),'Asia/Kolkata'))::date into d from public.accounts ac join public.workforce_portals p on p.account_id=ac.id join public.workforce_access l on l.account_id=ac.id
 join public.payroll_employees pe on pe.id=l.employee_id and pe.account_id=ac.id
 where ac.id=a and l.employee_id=e and l.enabled and l.session_hash=h and l.session_until>now() and pe.status='active' and p.active and p.self_service and (pe.joining_date is null or pe.joining_date<=(now() at time zone coalesce(nullif(btrim(to_jsonb(ac)->>'timezone'),''),'Asia/Kolkata'))::date) for update of pe;
 if d is null or exists(select 1 from public.payroll_salary_slips where account_id=a and employee_id=e and pay_month=extract(month from d) and pay_year=extract(year from d) and status in ('issued','paid')) then raise exception 'Locked';end if;
 if checkout then
 update public.workforce_days set clock_out=now(),revision=revision+1,hours=round(extract(epoch from (now()-clock_in))/3600,2) where account_id=a and employee_id=e and work_date=d and mark='pending' and clock_in is not null and clock_out is null;
 if not found then raise exception 'No open check-in';end if;
 else
 insert into public.workforce_days(account_id,employee_id,work_date,mark,clock_in) values(a,e,d,'pending',now());
 end if;
 insert into public.workforce_events(account_id,employee_id,action) values(a,e,case when checkout then 'out' else 'in' end);
end $$;

commit;
select proname, position('to_jsonb(ac)' in prosrc)>0 and position('calendar_settings' in prosrc)=0
  and position('ac.timezone' in prosrc)=0 as timezone_fix
from pg_proc where oid in ('public.workforce_mark(uuid,uuid,date,jsonb)'::regprocedure,
'public.workforce_punch(uuid,uuid,text,boolean)'::regprocedure);

