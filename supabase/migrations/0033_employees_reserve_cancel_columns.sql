-- 2026-12-29: hiring from the reserve copies the whole reserve row into employees (save: hireReserve). The reserve
-- cancellation columns added on 2026-12-28 were missing in employees, so every hire from the reserve failed (PGRST204).
-- They stay null on employees. Any new column on reserves must be added to employees too, or left out in hireReserve.
alter table public.employees
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text,
  add column if not exists cancelled_by text;
notify pgrst, 'reload schema';
