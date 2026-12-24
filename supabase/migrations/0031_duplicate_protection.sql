-- Owner 2026-12-25 (approved: "Option A", items 1-5): duplicate protection in the database itself, so two phones
-- sending the same person at the same moment can't both be saved. Same rules as the save function, enforced atomically.
-- Backup taken first: schema "backup" (reserves_20261225, employees_20261225, app_settings_20261225, defs_20261225).
-- No column or existing data changes, except a review flag on the one existing duplicate reserve (both rows kept).
--
-- 1. Employees: one person (normalized national ID / Iqama) can't have two overlapping work periods (dates inclusive,
--    no stop date = still at work). Re-hire from the day after the stop date is allowed; other seasons are other dates.
-- 2. Employees: one IBAN belongs to one person (the same person may come back with the same IBAN).
-- 3. Reserves and employees: writers of the same person / IBAN wait for each other (advisory locks until commit), then:
--    a person can't be twice in the open reserve list (30 days), and an IBAN can't be another person's (open reserve or hire).
-- 4. The replacement window follows the owner's setting replace_days (default 5) and the owner is not limited, as in the app.
-- 5. The existing duplicate reserve (same ID entered twice, 0.15 s apart, 2026-12-24) is flagged dup_review on both rows.
--
-- Rollback: see 0031_duplicate_protection_rollback.sql (tested inside a rolled-back transaction before this was applied).

create extension if not exists btree_gist with schema extensions;

-- National ID / Iqama key: Arabic-Indic digits to 0-9, everything that isn't a digit removed; empty = no key.
create or replace function public.id_key(t text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select nullif(regexp_replace(translate(coalesce(t, ''), '٠١٢٣٤٥٦٧٨٩', '0123456789'), '\D', '', 'g'), '')
$$;

alter table public.employees
  add constraint employees_no_overlap_person
  exclude using gist (
    public.id_key(id_number) with =,
    daterange(start_date, coalesce(stop_date, 'infinity'::date), '[]') with &&
  ) where (start_date is not null and public.id_key(id_number) is not null);

alter table public.employees
  add constraint employees_iban_one_person
  exclude using gist (iban_norm with =, public.id_key(id_number) with <>)
  where (iban_norm is not null and public.id_key(id_number) is not null);

create or replace function public.person_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  k text := public.id_key(new.id_number);
  ib text := nullif(upper(regexp_replace(coalesce(new.iban, ''), '\s', '', 'g')), '');
  x text;
begin
  -- Same person or same IBAN: the second writer waits here until the first one commits, then sees its row.
  foreach x in array coalesce((select array_agg(v order by v) from unnest(array[
      case when k is not null then 'person:' || k end, case when ib is not null then 'iban:' || ib end]) v where v is not null), '{}') loop
    perform pg_advisory_xact_lock(hashtext(x));
  end loop;
  if k is null then return new; end if;
  if tg_table_name = 'reserves' then
    if new.hired_at is not null then return new; end if;
    if exists (select 1 from public.reserves r where r.id <> new.id and r.hired_at is null
                and r.created_at >= now() - interval '30 days' and public.id_key(r.id_number) = k) then
      raise exception 'reserve_dup' using errcode = 'P0001';
    end if;
    if ib is not null and (
         exists (select 1 from public.reserves r where r.id <> new.id and r.hired_at is null
                  and r.created_at >= now() - interval '30 days' and r.iban_norm = ib and public.id_key(r.id_number) <> k)
      or exists (select 1 from public.employees e where e.iban_norm = ib and public.id_key(e.id_number) <> k)) then
      raise exception 'bank_taken' using errcode = 'P0001';
    end if;
  elsif ib is not null then   -- employees (employee vs employee is the constraint above)
    if exists (select 1 from public.reserves r where r.hired_at is null and r.created_at >= now() - interval '30 days'
                and r.iban_norm = ib and public.id_key(r.id_number) <> k) then
      raise exception 'bank_taken' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

create trigger person_guard before insert or update of id_number, iban on public.reserves
  for each row execute function public.person_guard();
create trigger person_guard before insert or update of id_number, iban on public.employees
  for each row execute function public.person_guard();

create or replace function public.employees_replace_window() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $$
declare days int;
begin
  -- Owner 2026-12-25: the window is the owner's setting replace_days (default 5), and the owner is not limited.
  if new.stop_type = 'replaced' and old.stop_type is distinct from 'replaced' and new.updated_by is distinct from 'owner' then
    select case when (config->>'replace_days') ~ '^\d+$' then (config->>'replace_days')::int end into days
      from public.app_settings where id = 1;
    if new.start_date is null or ((now() at time zone 'Asia/Riyadh')::date - new.start_date::date) > coalesce(days, 5) then
      raise exception 'replace_late' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

-- The existing duplicate reserve: both rows kept, both flagged for the owner's review.
with d as (
  select id, row_number() over w as copy, count(*) over (partition by public.id_key(id_number)) as n,
         first_value(id) over w as first_id
    from public.reserves where hired_at is null and public.id_key(id_number) is not null
  window w as (partition by public.id_key(id_number) order by created_at)
)
update public.reserves r
   set flags = coalesce(r.flags, '{}'::jsonb) || jsonb_build_object('dup_review', jsonb_build_object(
         'flagged_at', now(), 'group', d.first_id, 'copy', d.copy, 'of', d.n,
         'note', 'same ID entered more than once; both kept for review (owner 2026-12-25)'))
  from d where d.id = r.id and d.n > 1;

revoke all on function public.person_guard() from public, anon, authenticated;
