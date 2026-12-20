-- Local verification for database/remove-mrn-and-cleanup.sql.
-- Uses synthetic rows only. Runs inside one transaction and rolls back.
-- Pure ASCII.

\set ON_ERROR_STOP on

begin;

create table if not exists public.records (
  id text primary key,
  type text,
  status text,
  member_id text,
  data jsonb
);

create table if not exists public.config (
  key text primary key,
  value jsonb not null
);

create table if not exists public.fellow_consult (
  id uuid primary key,
  member_id text,
  case_date date,
  initials text not null default '',
  mrn3 text not null default '',
  team text not null default '',
  notes text not null default ''
);

create table if not exists public.fellow_report (
  id uuid primary key,
  member_id text,
  case_date date,
  mrn text not null default '',
  notes text not null default ''
);

insert into public.records (id, type, status, member_id, data) values
  ('syn-case-1', 'case', 'approved', 'm-syn-1',
   '{"initials":"A.B.","mrn":"SYN-1001","clinic":"demo","notes":"synthetic"}'::jsonb),
  ('syn-consult-1', 'consult', 'approved', 'm-syn-1',
   '{"initials":"C.D.","mrn3":"123","patient_id":"SYN-P","team":"primary"}'::jsonb),
  ('syn-cl-1', 'cl', 'approved', 'm-syn-1',
   '{"date":"2027-01-04","national_id":"SYN-N","iqama":"SYN-I","file_no":"SYN-F","hosp_id":"SYN-H","medical_record":"SYN-M","referral":"synthetic"}'::jsonb);

insert into public.config (key, value) values
  ('activePages', '{"off":["schedule"]}'::jsonb),
  ('activePagesMine', '{"off":[]}'::jsonb),
  ('activePagesSplit', '{"ownerExempt":true}'::jsonb),
  ('pagesSplit', 'true'::jsonb),
  ('settings', '{"dept":"Synthetic"}'::jsonb);

insert into public.fellow_consult (id, member_id, case_date, initials, mrn3, team, notes) values
  ('11111111-1111-4111-8111-111111111111', 'm-syn-1', '2027-01-04', 'E.F.', '456', 'consult', 'synthetic');

insert into public.fellow_report (id, member_id, case_date, mrn, notes) values
  ('22222222-2222-4222-8222-222222222222', 'm-syn-1', '2027-01-05', 'SYN-2002', 'synthetic');

-- First run.
update public.records r
   set data = coalesce((
     select jsonb_object_agg(e.key, e.value)
       from jsonb_each(r.data) e
      where e.key !~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)'
   ), '{}'::jsonb)
 where r.data is not null
   and jsonb_typeof(r.data) = 'object'
   and exists (
     select 1
       from jsonb_object_keys(r.data) k
      where k ~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)'
   );

alter table if exists public.fellow_consult drop column if exists mrn3;
alter table if exists public.fellow_report drop column if exists mrn;

delete from public.config
 where key in ('activePages', 'activePagesMine', 'activePagesSplit', 'pagesSplit');

-- Second run checks idempotency.
update public.records r
   set data = coalesce((
     select jsonb_object_agg(e.key, e.value)
       from jsonb_each(r.data) e
      where e.key !~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)'
   ), '{}'::jsonb)
 where r.data is not null
   and jsonb_typeof(r.data) = 'object'
   and exists (
     select 1
       from jsonb_object_keys(r.data) k
      where k ~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)'
   );

alter table if exists public.fellow_consult drop column if exists mrn3;
alter table if exists public.fellow_report drop column if exists mrn;

delete from public.config
 where key in ('activePages', 'activePagesMine', 'activePagesSplit', 'pagesSplit');

do $check$
declare
  leftover int;
  kept int;
begin
  select count(*) into leftover
    from public.records r,
         lateral jsonb_object_keys(r.data) k
   where k ~* '(mrn|patient|national|iqama|file_no|file_num|hosp_id|medical_record)';
  if leftover <> 0 then
    raise exception 'identifier keys remain: %', leftover;
  end if;

  select count(*) into kept
    from public.records
   where id = 'syn-case-1'
     and data ->> 'initials' = 'A.B.'
     and data ->> 'clinic' = 'demo';
  if kept <> 1 then
    raise exception 'non-identifier case fields were not kept';
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'fellow_consult' and column_name = 'mrn3'
  ) then
    raise exception 'fellow_consult.mrn3 is still present';
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'fellow_report' and column_name = 'mrn'
  ) then
    raise exception 'fellow_report.mrn is still present';
  end if;

  if exists (
    select 1 from public.config
     where key in ('activePages', 'activePagesMine', 'activePagesSplit', 'pagesSplit')
  ) then
    raise exception 'removed config keys are still present';
  end if;

  if not exists (select 1 from public.config where key = 'settings') then
    raise exception 'kept config key settings was removed';
  end if;
end
$check$;

rollback;
