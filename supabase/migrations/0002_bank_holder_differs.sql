-- Flag when the bank account holder's name differs from the employee's ID name (allowed, just informational).
alter table public.employees add column if not exists bank_holder_differs boolean not null default false;
