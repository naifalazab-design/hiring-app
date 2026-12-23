-- Owner 2026-12-23: every employee has their own employee no., a replacement too (it takes only the route no.).
-- emp_code is unique (employees_emp_code_key), locked after saving (employees_fixed), and now only the database assigns it.
alter table public.employees alter column emp_code set generated always;
