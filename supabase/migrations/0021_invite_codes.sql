-- Activation codes made by the owner. Each code opens the app on one phone, with the region and level the owner chose,
-- with no approval step. The user must type their name and pick their region; the code then belongs to that one phone.
create table if not exists invite_codes (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  batch       text not null,
  region      text check (region in ('central', 'west', 'east', 'south')),   -- empty = the user picks it when activating
  role        text not null check (role in ('supervisor', 'manager')),
  label       text,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  used_at     timestamptz,
  used_by     uuid references devices(id),
  revoked_at  timestamptz,
  updated_by  text
);
create index if not exists invite_codes_batch on invite_codes (batch);
alter table invite_codes enable row level security;
revoke all on invite_codes from anon, authenticated;
drop trigger if exists audit_invites on invite_codes;
create trigger audit_invites after insert or update on invite_codes for each row execute function audit_row();
drop trigger if exists no_delete on invite_codes;
create trigger no_delete before delete on invite_codes for each row execute function forbid_delete();
drop trigger if exists no_truncate on invite_codes;
create trigger no_truncate before truncate on invite_codes for each statement execute function forbid_delete();

-- A phone opened by a code stops working when its access ends (empty = no end date, for phones the owner approved by hand).
alter table devices add column if not exists expires_at timestamptz;
alter table devices add column if not exists invite_id uuid references invite_codes(id);
