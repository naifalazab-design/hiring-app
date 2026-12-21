-- Owner's rule (2026-12-21): a bank account in another person's name needs that person's name, ID number and a photo of their Iqama / ID.
alter table public.employees
  add column if not exists holder_name text,
  add column if not exists holder_id_number text,
  add column if not exists holder_id_image_path text;
