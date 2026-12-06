-- Device approval: each phone asks once, the manager approves it, and the approval
-- belongs to that phone only (a random token kept on it; only its hash is stored here).
create table if not exists public.devices (
  id          uuid primary key default gen_random_uuid(),
  token_hash  text not null unique,
  name        text not null,
  info        text,
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at  timestamptz not null default now(),
  decided_at  timestamptz,
  last_seen   timestamptz
);
alter table public.devices enable row level security;

alter table public.employees add column if not exists device_id uuid references public.devices(id) on delete set null;
