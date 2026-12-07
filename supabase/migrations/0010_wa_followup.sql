-- Contract follow-up: reminders sent to the employee, and when their direct manager was alerted
-- (the person chosen in "started with", after 4 hours without acceptance).
alter table employees add column if not exists wa_reminders int not null default 0;
alter table employees add column if not exists wa_last_reminder_at timestamptz;
alter table employees add column if not exists manager_alerted_at timestamptz;
-- Staff mobile numbers, for alerting a manager on WhatsApp.
alter table staff add column if not exists phone text;
