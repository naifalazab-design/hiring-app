-- Where the hire was entered (the phone's GPS at save time), required for new hires.
alter table employees add column if not exists geo_lat double precision;
alter table employees add column if not exists geo_lng double precision;
alter table employees add column if not exists geo_accuracy real;
alter table employees add column if not exists geo_at timestamptz;

-- One bank account per person: normalised IBAN / account number, for the uniqueness check.
alter table employees add column if not exists iban_norm text generated always as (nullif(upper(regexp_replace(coalesce(iban, ''), '\s', '', 'g')), '')) stored;
alter table employees add column if not exists account_norm text generated always as (nullif(regexp_replace(coalesce(account_number, ''), '\D', '', 'g'), '')) stored;
create index if not exists employees_iban_norm_idx on employees (iban_norm);
create index if not exists employees_account_norm_idx on employees (account_norm);

-- The person using a phone gives these when asking for access.
alter table devices add column if not exists employee_no text;
alter table devices add column if not exists email text;
alter table devices add column if not exists phone text;
