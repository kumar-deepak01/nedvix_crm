begin;
create unique index workforce_emp_scope on public.payroll_employees(account_id,id);
create table public.workforce_portals(
 account_id uuid primary key references public.accounts(id) on delete cascade,
 slug text unique not null check(slug ~ '^[a-z0-9][a-z0-9-]{2,47}$'),
 active boolean not null default false, self_service boolean not null default false,
 weekly_off integer not null default 0 check(weekly_off between 0 and 6),
 revision integer not null default 1);
create table public.workforce_access(
 account_id uuid not null references public.workforce_portals on delete cascade,
 employee_id uuid not null, primary key(account_id,employee_id),
 foreign key(account_id,employee_id) references public.payroll_employees(account_id,id) on delete cascade,
 enabled boolean not null default true, invitation text, expires timestamptz,
 verifier text, session_hash text, session_until timestamptz, version uuid not null default gen_random_uuid());
create table public.workforce_days(
 account_id uuid not null references public.workforce_portals on delete cascade,
 employee_id uuid not null, work_date date not null, primary key(account_id,employee_id,work_date),
 foreign key(account_id,employee_id) references public.payroll_employees(account_id,id) on delete restrict,
 mark text not null check(mark in ('present','absent','half','leave','unpaid','off','pending')),
 hours numeric(5,2) check(hours between 0 and 24), sessions int check(sessions between 0 and 100),
 clock_in timestamptz,clock_out timestamptz,revision int not null default 1, actor uuid, reason text);
create table public.workforce_events(
 id uuid primary key default gen_random_uuid(), account_id uuid not null references public.accounts on delete cascade,
 employee_id uuid, actor uuid, action text not null, prior jsonb, current_row jsonb,
 logged_at timestamptz not null default now());
create table public.workforce_limits(bucket text primary key, hits integer not null, until_at timestamptz not null);
create index workforce_register on public.workforce_days(account_id,work_date);
create index workforce_expiry on public.workforce_limits(until_at);
create index workforce_history on public.workforce_events(account_id,logged_at desc);
create function public.workforce_attempt(k text) returns boolean language plpgsql set search_path='' as $$
declare count_now int;
begin
 delete from public.workforce_limits where until_at<now();
 insert into public.workforce_limits values(k,1,now()+interval '15 minutes')
 on conflict(bucket) do update set hits=public.workforce_limits.hits+1 returning hits into count_now;
 return count_now<=case when left(k,3)='ip:' then 200 else 10 end;
end $$;
create function public.workforce_delegate(a uuid,u uuid,e uuid,enabled boolean) returns void language plpgsql set search_path='' as $$
begin
 if not exists(select from public.profiles where account_id=a and user_id=u and account_role='owner') or not exists(select from public.profiles where account_id=a and user_id=e and account_role<>'owner') then raise exception 'Invalid delegation'; end if;
 insert into public.billing_permissions(account_id,user_id,permissions) values(a,e,case when enabled then array['attendance.manage'] else array[]::text[] end)
 on conflict(account_id,user_id) do update set permissions=array_remove(public.billing_permissions.permissions,'attendance.manage')||excluded.permissions;
 insert into public.workforce_events(account_id,actor,action,current_row) values(a,u,'delegate',jsonb_build_object('user_id',e,'enabled',enabled));
end $$;
revoke all on function public.workforce_delegate(uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.workforce_delegate(uuid,uuid,uuid,boolean) to service_role;
create function public.workforce_guard() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_table_name='workforce_portals' then
   if new.weekly_off<>old.weekly_off and exists(select from public.workforce_days where account_id=old.account_id) then raise exception 'Calendar already in use'; end if;
   if new.slug<>old.slug or new.active<>old.active then
     update public.workforce_access set version=gen_random_uuid(),session_hash=null,invitation=null where account_id=old.account_id;
   end if;
   new.revision=old.revision+1;
 else
   if new.status<>'active' or new.employee_code<>old.employee_code or new.email is distinct from old.email then
     delete from public.workforce_access where account_id=old.account_id and employee_id=old.id;
   end if;
 end if;
 return new;
end $$;
create trigger workforce_change before update on public.workforce_portals for each row execute function public.workforce_guard();
create trigger workforce_disable after update on public.payroll_employees for each row execute function public.workforce_guard();
create function public.workforce_mark(a uuid,u uuid,d date,changes jsonb) returns void language plpgsql set search_path='' as $$
declare r record; previous public.workforce_days; saved public.workforce_days; zone_name text;
begin
 select coalesce(ac.timezone,'Asia/Kolkata') into zone_name from public.accounts ac join public.workforce_portals p on ac.id=p.account_id where ac.id=a and p.active for share of p;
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
create function public.workforce_punch(a uuid,e uuid,h text,checkout boolean) returns void language plpgsql set search_path='' as $$
declare d date;
begin
 select (now() at time zone coalesce(ac.timezone,'Asia/Kolkata'))::date into d from public.accounts ac join public.workforce_portals p on p.account_id=ac.id join public.workforce_access l on l.account_id=ac.id
 join public.payroll_employees pe on pe.id=l.employee_id and pe.account_id=ac.id
 where ac.id=a and l.employee_id=e and l.enabled and l.session_hash=h and l.session_until>now() and pe.status='active' and p.active and p.self_service and (pe.joining_date is null or pe.joining_date<=(now() at time zone coalesce(ac.timezone,'Asia/Kolkata'))::date) for update of pe;
 if d is null or exists(select 1 from public.payroll_salary_slips where account_id=a and employee_id=e and pay_month=extract(month from d) and pay_year=extract(year from d) and status in ('issued','paid')) then raise exception 'Locked';end if;
 if checkout then
 update public.workforce_days set clock_out=now(),revision=revision+1,hours=round(extract(epoch from (now()-clock_in))/3600,2) where account_id=a and employee_id=e and work_date=d and mark='pending' and clock_in is not null and clock_out is null;
 if not found then raise exception 'No open check-in';end if;
 else
 insert into public.workforce_days(account_id,employee_id,work_date,mark,clock_in) values(a,e,d,'pending',now());
 end if;
 insert into public.workforce_events(account_id,employee_id,action) values(a,e,case when checkout then 'out' else 'in' end);
end $$;
do $$ declare t text;begin
 foreach t in array array['workforce_portals','workforce_access','workforce_days','workforce_events','workforce_limits'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
revoke all on function public.workforce_attempt(text),public.workforce_mark(uuid,uuid,date,jsonb),public.workforce_punch(uuid,uuid,text,boolean),public.workforce_guard() from public,anon,authenticated;
grant execute on function public.workforce_attempt(text),public.workforce_mark(uuid,uuid,date,jsonb),public.workforce_punch(uuid,uuid,text,boolean),public.workforce_guard() to service_role;
commit;
