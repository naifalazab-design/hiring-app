-- Rollback of 0031_duplicate_protection.sql (owner 2026-12-25). Instant; no data is lost.
-- save v62 keeps working without these (it only translates their refusals); v61 is in git too.
alter table public.employees drop constraint if exists employees_no_overlap_person;
alter table public.employees drop constraint if exists employees_iban_one_person;
drop trigger if exists person_guard on public.employees;
drop trigger if exists person_guard on public.reserves;
drop function if exists public.person_guard();
drop function if exists public.id_key(text);
-- The replacement window as it was before (5 days fixed, the owner limited too):
create or replace function public.employees_replace_window() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $function$
begin
  if new.stop_type = 'replaced' and old.stop_type is distinct from 'replaced'
     and (new.start_date is null or ((now() at time zone 'Asia/Riyadh')::date - new.start_date::date) > 5) then
    raise exception 'replace_late' using errcode = 'P0001';
  end if;
  return new;
end $function$;
-- Optional: remove the review flag of the duplicate reserve (the two rows themselves are never touched).
-- update public.reserves set flags = flags - 'dup_review' where flags ? 'dup_review';
-- btree_gist may stay installed (harmless).
