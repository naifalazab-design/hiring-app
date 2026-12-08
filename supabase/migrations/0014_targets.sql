-- Hiring targets (headcount) per city, or per whole region when district is null. Set by the owner.
create table if not exists targets (
  key text primary key,                 -- the city code, or 'region:<code>' for a whole-region target
  region text not null check (region in ('central','west','east','south')),
  district text,
  target int not null check (target >= 0),
  updated_at timestamptz not null default now()
);
alter table targets enable row level security;

insert into targets (key, region, district, target) values
  ('riyadh','central','riyadh',221), ('kharj','central','kharj',10), ('buraidah','central','buraidah',18),
  ('hail','central','hail',7), ('dawadmi','central','dawadmi',7),
  ('arar','east','arar',7), ('dammam','east','dammam',110), ('hafer','east','hafer',11), ('hofuf','east','hofuf',24),
  ('jubail','east','jubail',18), ('khafji','east','khafji',9), ('qurayyat','east','qurayyat',5), ('rafha','east','rafha',4),
  ('sakaka','east','sakaka',7), ('tabarjal','east','tabarjal',3), ('turaif','east','turaif',2),
  ('jeddah','west','jeddah',91), ('makkah','west','makkah',28), ('taif','west','taif',18), ('madinah','west','madinah',13),
  ('tabuk','west','tabuk',11), ('yanbu','west','yanbu',9), ('rabigh','west','rabigh',2), ('umluj','west','umluj',2),
  ('hanakiya','west','hanakiya',2), ('alula','west','alula',2),
  ('haram_madinah','west','haram_madinah',32), ('haram_makkah','west','haram_makkah',75),
  ('region:south','south',null,95)
on conflict (key) do nothing;
