-- What each user may see or do, set by the owner per device (yes/no). Null = the defaults of the user's level.
alter table devices add column if not exists perms jsonb;
