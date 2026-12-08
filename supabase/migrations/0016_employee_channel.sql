-- Sales channel of each hire (MT modern trade, TT traditional trade, WH wholesale), to match the HC plan's waves.
alter table employees add column if not exists channel text check (channel in ('MT','TT','WH'));
