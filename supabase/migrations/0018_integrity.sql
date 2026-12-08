-- Data integrity: nothing entered is ever deleted, every change is kept with its old values and who made it,
-- and core facts of a hire can't be rewritten after the fact.

-- 1) The public key gets no table rights at all (the app only talks to the server functions).
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- 2) Who made each change, and server-side warning flags on a hire.
alter table employees add column if not exists updated_by text;
alter table employees add column if not exists flags jsonb not null default '{}'::jsonb;
alter table targets add column if not exists updated_by text;
-- A person leaves the roster without being deleted.
alter table staff add column if not exists removed_at timestamptz;

-- 3) Change log: append-only. Every insert/update keeps the old and new row, the changed fields and the actor.
create table if not exists audit_log (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  tbl      text not null,
  row_id   text,
  op       text not null,            -- INSERT / UPDATE / VIEW / LOGIN_FAIL ...
  actor    text,
  changed  text[],
  old      jsonb,
  new      jsonb
);
create index if not exists audit_log_row_idx on audit_log (tbl, row_id, at);
create index if not exists audit_log_at_idx on audit_log (at desc);
alter table audit_log enable row level security;
revoke all on audit_log from anon, authenticated;

create or replace function audit_row() returns trigger language plpgsql security definer set search_path = public as $$
declare o jsonb; n jsonb; ch text[];
begin
  n := to_jsonb(new);
  if tg_op = 'UPDATE' then
    o := to_jsonb(old);
    select array_agg(k order by k) into ch from jsonb_object_keys(n) k
      where (n -> k) is distinct from (o -> k) and k not in ('updated_at', 'last_seen');
    if ch is null then return new; end if;   -- nothing that matters changed (e.g. last_seen only)
  end if;
  insert into audit_log (tbl, row_id, op, actor, changed, old, new)
  values (tg_table_name, n ->> coalesce(nullif(tg_argv[0], ''), 'id'), tg_op, n ->> 'updated_by', ch, o, n);
  return new;
end $$;

drop trigger if exists audit_employees on employees;
create trigger audit_employees after insert or update on employees for each row execute function audit_row();
drop trigger if exists audit_staff on staff;
create trigger audit_staff after insert or update on staff for each row execute function audit_row();
drop trigger if exists audit_devices on devices;
create trigger audit_devices after insert or update on devices for each row execute function audit_row();
drop trigger if exists audit_targets on targets;
create trigger audit_targets after insert or update on targets for each row execute function audit_row('key');

-- 4) No deleting, no emptying: hires, roster, phones and the log itself.
create or replace function forbid_delete() returns trigger language plpgsql as $$
begin
  raise exception 'Deleting from % is not allowed (records are kept permanently)', tg_table_name using errcode = 'P0001';
end $$;
do $$ declare t text; begin
  foreach t in array array['employees', 'staff', 'devices', 'audit_log', 'targets'] loop
    execute format('drop trigger if exists no_delete on %I', t);
    execute format('create trigger no_delete before delete on %I for each row execute function forbid_delete()', t);
    execute format('drop trigger if exists no_truncate on %I', t);
    execute format('create trigger no_truncate before truncate on %I for each statement execute function forbid_delete()', t);
  end loop;
end $$;
-- The log can't be edited either.
create or replace function forbid_update() returns trigger language plpgsql as $$
begin raise exception 'The change log cannot be edited' using errcode = 'P0001'; end $$;
drop trigger if exists no_update on audit_log;
create trigger no_update before update on audit_log for each row execute function forbid_update();

-- 5) A hire's identity can't move: its id, employee code, entry time and the phone that entered it.
create or replace function employees_fixed() returns trigger language plpgsql as $$
begin
  if new.id is distinct from old.id or new.emp_code is distinct from old.emp_code or new.created_at is distinct from old.created_at
     or (new.device_id is distinct from old.device_id and old.device_id is not null) then
    raise exception 'Fixed fields of a hire cannot change' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists employees_fixed on employees;
create trigger employees_fixed before update on employees for each row execute function employees_fixed();

-- 6) What the photo reader returned for each photo (by the photo's fingerprint), to compare with what was saved.
create table if not exists scans (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  device_id  uuid,
  kind       text not null,
  image_sha  text not null,
  data       jsonb not null
);
create index if not exists scans_sha_idx on scans (image_sha);
alter table scans enable row level security;
revoke all on scans from anon, authenticated;
drop trigger if exists no_delete on scans;
create trigger no_delete before delete on scans for each row execute function forbid_delete();

-- 7) Wrong owner-passcode attempts, to slow down guessing.
create table if not exists auth_fail (
  id  bigint generated always as identity primary key,
  at  timestamptz not null default now(),
  ip  text
);
create index if not exists auth_fail_ip_idx on auth_fail (ip, at);
alter table auth_fail enable row level security;
revoke all on auth_fail from anon, authenticated;

-- Starting point of the log: the state of every hire when this was applied.
insert into audit_log (tbl, row_id, op, actor, new) select 'employees', id::text, 'BASELINE', 'system', to_jsonb(e) from employees e;
