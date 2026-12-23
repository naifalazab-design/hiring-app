-- Owner's request (2026-12-23, "افتحو"): a hire may start before the city's first wave. It is counted on the first
-- wave's day, so early hires still can't exceed that day's budget. Everything else as in 0026.
create or replace function public.employees_budget_cap() returns trigger
language plpgsql security definer set search_path = public as $$
declare s date; first_day date; has_city boolean; lim int; n int;
begin
  if new.updated_by = 'owner' or new.replaces_id is not null or new.start_date is null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('budget:' || coalesce(new.region, '')));
  select exists(select 1 from hc_plan where region = new.region and district = new.district) into has_city;
  if not has_city and not exists(select 1 from hc_plan where region = new.region) then return new; end if;
  select min(start_date) into first_day from hc_plan
   where region = new.region and (not has_city or district = new.district) and start_date is not null;
  s := greatest(new.start_date, coalesce(first_day, new.start_date));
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
