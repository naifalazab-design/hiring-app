-- Employees onboarding data. Only the server functions (service role) can read/write:
-- RLS is on with no policies, so the public anon key gets no direct access.
create table if not exists public.employees (
  id               uuid primary key,
  name_ar          text,
  name_en          text,
  id_number        text,
  doc_type         text,
  nationality      text,
  occupation       text,
  birth_date       date,
  id_expiry        date,
  employer         text,
  religion         text,
  issue_place      text,
  issue_date       date,
  bank_holder      text,
  bank_name        text,
  account_number   text,
  iban             text,
  start_date       date,
  started_with     text,
  stop_date        date,
  location         text,
  notes            text,
  supervisor       text,
  id_image_path    text,
  bank_image_path  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists employees_id_number_idx on public.employees (id_number);

alter table public.employees enable row level security;

-- Private bucket for ID and bank card photos.
insert into storage.buckets (id, name, public)
values ('onboarding', 'onboarding', false)
on conflict (id) do nothing;
