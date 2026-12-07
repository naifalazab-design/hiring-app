-- Each hire names its supervisor from the staff roster; the hire's region and city follow that person.
alter table employees add column if not exists staff_id uuid references staff(id) on delete set null;
