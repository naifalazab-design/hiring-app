-- Owner 2026-12-25 (phase 1, data safety): a replacement ends the old hire, saves the new one and links them
-- in ONE transaction. Rows of employees can never be deleted (no_delete trigger), so a half-done replacement
-- could not be undone afterwards: everything happens together or nothing happens.
-- Order: the route number is unique among live hires (employees_route_no_live), so the old hire is ended first,
-- then the replacement (same route number) is inserted, then the two are linked. Any failure undoes all three.
-- No table, column or existing function changes. Callable only by the server (service role).
-- Rollback: drop function public.save_replacement(jsonb, uuid, date, text, text);  (save v60 does not use it)
create or replace function public.save_replacement(p_row jsonb, p_old uuid, p_date date, p_reason text, p_actor text)
returns table(route_no text, emp_code bigint)
language plpgsql security definer set search_path = public as $$
declare cols text; n int; new_id uuid := (p_row->>'id')::uuid;
begin
  update public.employees
     set stop_date = p_date, stopped_at = now(), stop_type = 'replaced', stop_reason = p_reason, updated_at = now(), updated_by = p_actor
   where id = p_old and stop_date is null and replaced_by is null;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'replace_invalid' using errcode = 'P0001'; end if;
  select string_agg(quote_ident(a.attname), ',') into cols
    from pg_attribute a
   where a.attrelid = 'public.employees'::regclass and a.attnum > 0 and not a.attisdropped
     and a.attgenerated = '' and p_row ? a.attname;
  execute format('insert into public.employees (%s) select %s from jsonb_populate_record(null::public.employees, $1)', cols, cols) using p_row;
  update public.employees set replaced_by = new_id where id = p_old;
  return query select e.route_no, e.emp_code from public.employees e where e.id = new_id;
end $$;
revoke all on function public.save_replacement(jsonb, uuid, date, text, text) from public, anon, authenticated;
grant execute on function public.save_replacement(jsonb, uuid, date, text, text) to service_role;
