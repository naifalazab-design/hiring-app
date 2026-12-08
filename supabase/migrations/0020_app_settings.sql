-- System settings set by the owner (one row): GPS rule, date grace periods, locks, and each level's default permissions.
create table if not exists app_settings (
  id          int primary key default 1 check (id = 1),
  config      jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  updated_by  text
);
alter table app_settings enable row level security;
revoke all on app_settings from anon, authenticated;
insert into app_settings (id, config, updated_by) values (1, '{}'::jsonb, 'system') on conflict (id) do nothing;
drop trigger if exists audit_settings on app_settings;
create trigger audit_settings after insert or update on app_settings for each row execute function audit_row();
drop trigger if exists no_delete on app_settings;
create trigger no_delete before delete on app_settings for each row execute function forbid_delete();
drop trigger if exists no_truncate on app_settings;
create trigger no_truncate before truncate on app_settings for each statement execute function forbid_delete();
