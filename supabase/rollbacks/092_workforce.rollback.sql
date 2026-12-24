-- Destructive rollback for an unused deployment only. Refuse to discard records.
begin;
do $$ begin if exists(select from public.workforce_portals) or exists(select from public.workforce_events) then raise exception 'Export and reconcile workforce records first';end if; end $$;
drop trigger workforce_disable on public.payroll_employees;
drop trigger workforce_change on public.workforce_portals;
drop function public.workforce_delegate(uuid,uuid,uuid,boolean),public.workforce_guard(),public.workforce_attempt(text),public.workforce_mark(uuid,uuid,date,jsonb),public.workforce_punch(uuid,uuid,text,boolean);
drop table public.workforce_access,public.workforce_days,public.workforce_events,public.workforce_limits,public.workforce_portals;
drop index public.workforce_emp_scope;
commit;
