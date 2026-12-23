-- Owner 2026-12-23: the stop (termination) date is the start date or later, never before; for everyone, the owner too.
alter table public.employees add constraint employees_stop_after_start check (stop_date is null or start_date is null or stop_date >= start_date);
