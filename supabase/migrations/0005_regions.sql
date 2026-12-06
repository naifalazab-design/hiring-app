-- Each approved phone belongs to one of the 13 Saudi regions (set by the owner).
-- Every hire is stamped with the region of the phone that entered it, at save time.
alter table public.devices add column if not exists region text
  check (region in ('riyadh','makkah','madinah','qassim','eastern','asir','tabuk','hail','northern','jazan','najran','baha','jouf'));
alter table public.employees add column if not exists region text
  check (region in ('riyadh','makkah','madinah','qassim','eastern','asir','tabuk','hail','northern','jazan','najran','baha','jouf'));
