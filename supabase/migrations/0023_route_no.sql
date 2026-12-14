-- Route number (رقم خط السير): 27RAM0001 … 27RAM5000, one per hire, in the order hires were entered.
-- Existing hires get theirs by entry time; each new hire gets the next one. It never changes once given.
create sequence if not exists route_no_seq minvalue 1 maxvalue 5000 no cycle;
alter table employees add column if not exists route_no text;

with o as (select id, row_number() over (order by created_at, id) n from employees where route_no is null)
update employees e set route_no = '27RAM' || lpad(o.n::text, 4, '0') from o where o.id = e.id;

select setval('route_no_seq', greatest((select count(*) from employees), 1), (select count(*) from employees) > 0);

create or replace function next_route_no() returns text language sql volatile set search_path = public as $$
  select '27RAM' || lpad(nextval('route_no_seq')::text, 4, '0')
$$;
revoke execute on function public.next_route_no() from public, anon, authenticated;

alter table employees alter column route_no set default next_route_no();
alter table employees alter column route_no set not null;
alter table employees add constraint employees_route_no_key unique (route_no);

-- A hire's identity can't move: its id, employee code, route number, entry time and the phone that entered it.
create or replace function employees_fixed() returns trigger language plpgsql set search_path = public as $$
begin
  if new.id is distinct from old.id or new.emp_code is distinct from old.emp_code or new.route_no is distinct from old.route_no
     or new.created_at is distinct from old.created_at
     or (new.device_id is distinct from old.device_id and old.device_id is not null) then
    raise exception 'Fixed fields of a hire cannot change' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.employees_fixed() from public, anon, authenticated;
