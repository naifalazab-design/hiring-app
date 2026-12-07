-- The employee's mobile number (required for new hires; stored as 05XXXXXXXX).
alter table employees add column if not exists phone text;
