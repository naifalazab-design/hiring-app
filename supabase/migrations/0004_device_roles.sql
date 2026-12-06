-- Each approved phone is either a supervisor (sees only the hires it entered)
-- or a manager (sees and exports all hires). Only the owner (APP_PASSCODE) approves and sets roles.
alter table public.devices add column if not exists role text not null default 'supervisor' check (role in ('supervisor', 'manager'));
