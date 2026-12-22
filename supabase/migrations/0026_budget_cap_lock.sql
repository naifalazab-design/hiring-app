-- Owner's rule (2026-12-23): a city may never hold more people on a day than its budget for that day
-- (sum of hc_plan.required of the waves running that day). Enforced here, under a lock per region,
-- so two hires saved at the same moment can't both pass. Owner saves (updated_by='owner') and replacements are exempt.
create or replace function public.employees_budget_cap() returns trigger
language plpgsql security definer set search_path = public as $$
declare s date; has_city boolean; lim int; n int;
begin
  if new.updated_by = 'owner' or new.replaces_id is not null or new.start_date is null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('budget:' || coalesce(new.region, '')));
  s := new.start_date;
  select exists(select 1 from hc_plan where region = new.region and district = new.district) into has_city;
  if not has_city and not exists(select 1 from hc_plan where region = new.region) then return new; end if;
  select coalesce(sum(required), 0) into lim from hc_plan
   where region = new.region and (not has_city or district = new.district)
     and start_date <= s and (end_date is null or end_date >= s);
  select count(*) into n from employees
   where region = new.region and (not has_city or district = new.district)
     and start_date <= s and (stop_date is null or stop_date >= s) and id <> new.id;
  if n >= lim then
    raise exception 'budget_full limit=% actual=%', lim, n using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists employees_budget_cap on public.employees;
create trigger employees_budget_cap before insert on public.employees for each row execute function public.employees_budget_cap();
