-- Owner 2026-12-28: the uniform. Asked (yes / no, required) when someone goes on duty (new hire, hire from the reserve,
-- a replacement) and when a hire is stopped (stop, or the replaced hire). Older hires keep null (not asked then).
alter table employees add column if not exists uniform_received boolean;
alter table employees add column if not exists uniform_returned boolean;
comment on column employees.uniform_received is 'Did the employee receive the uniform when going on duty (owner 2026-12-28)';
comment on column employees.uniform_returned is 'Did the employee hand the uniform back when stopped (owner 2026-12-28)';
