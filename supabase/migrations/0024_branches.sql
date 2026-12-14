-- Almarai branch list (stores a merchandiser covers) and the extra hire fields the RRs Database needs.
-- The branch rows themselves (and the default store password) are loaded by the owner, not kept in this public repository.
create table if not exists branches (
  code           text primary key,          -- Branch CODE
  line_no        int,                       -- LineNumber in the branch list
  store_name     text,
  name_en        text,
  name_ar        text,
  lat            double precision,
  lng            double precision,
  region         text not null check (region in ('central','west','east','south')),
  city           text,                      -- city as written in the branch list
  district       text,                      -- the app's city code
  password       text,
  classification text,
  segment        text,                      -- MT / TT / WS
  coverage_days  text,
  updated_at     timestamptz not null default now()
);
alter table branches enable row level security;

-- A hire covers one or more branches (by code), has a job title and may hold a Baladiya card.
alter table employees add column if not exists branch_codes text[] not null default '{}';
alter table employees add column if not exists job_title text check (job_title in ('Retail Rep','Team Leader'));
alter table employees add column if not exists baladiya_card text check (baladiya_card in ('Yes','No'));
alter table employees add column if not exists baladiya_status text check (baladiya_status in ('Valid','Expired'));
create index if not exists employees_branch_codes on employees using gin (branch_codes);

-- The plan keeps the city name as written in the HC file.
alter table hc_plan add column if not exists city text;
