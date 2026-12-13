-- Replacing a new hire: within the owner's grace period (default 5 days from the start date) a hire can be ended
-- as "replaced" instead of stopped, and the next hire entered is linked to it as the replacement.
alter table employees add column if not exists stop_type text check (stop_type in ('stop', 'replaced'));
alter table employees add column if not exists stop_reason text;
alter table employees add column if not exists replaces_id uuid references employees(id);
alter table employees add column if not exists replaced_by uuid references employees(id);
