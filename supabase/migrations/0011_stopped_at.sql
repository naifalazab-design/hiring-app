-- When a hire was stopped (for the daily report: new = green, edited = yellow, stopped = red).
alter table employees add column if not exists stopped_at timestamptz;
update employees set stopped_at = updated_at where stop_date is not null and stopped_at is null;
