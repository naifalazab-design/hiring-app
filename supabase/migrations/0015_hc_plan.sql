-- Seasonal headcount plan: launch waves per region / channel (MT, TT, WH), with dates and counts.
-- Rows are per city where the plan has a city breakdown, otherwise for the whole area (district null).
-- area: central | west | haram | east | south (haram = West Haram, region west).
-- The plan's numbers are loaded by the owner, not kept in this public repository.
create table if not exists hc_plan (
  id bigserial primary key,
  region text not null check (region in ('central','west','east','south')),
  area text not null,
  channel text not null,
  batch text,
  district text,
  start_date date not null,
  end_date date not null,
  required int not null default 0,
  new_hire int not null default 0,
  moved_in int not null default 0,
  moved_out int not null default 0
);
alter table hc_plan enable row level security;
