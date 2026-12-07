-- Staff roster: the people who get accounts. Each phone is linked to one person, and its
-- role, region and city come from that person. The names are loaded separately (not kept in this repo).
-- Regions are now the company's 4 business regions; the city (district) sits inside a region.
create table if not exists staff (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  job_title text not null,
  line_manager text,
  region text not null check (region in ('central', 'west', 'east', 'south')),
  district text not null,
  role text not null check (role in ('manager', 'supervisor')),
  created_at timestamptz not null default now()
);
alter table staff enable row level security;

alter table devices drop constraint if exists devices_region_check;
alter table employees drop constraint if exists employees_region_check;
update devices set region = null where region is not null;
update employees set region = null where region is not null;
alter table devices add constraint devices_region_check check (region in ('central', 'west', 'east', 'south'));
alter table employees add constraint employees_region_check check (region in ('central', 'west', 'east', 'south'));

alter table devices add column if not exists staff_id uuid references staff(id) on delete set null;
alter table devices add column if not exists district text;
alter table employees add column if not exists district text;
