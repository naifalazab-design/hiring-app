-- Trigger functions: fixed search path, and nobody outside the database may call them.
alter function public.forbid_delete() set search_path = public;
alter function public.forbid_update() set search_path = public;
alter function public.employees_fixed() set search_path = public;
revoke execute on function public.audit_row(), public.forbid_delete(), public.forbid_update(), public.employees_fixed() from public, anon, authenticated;
