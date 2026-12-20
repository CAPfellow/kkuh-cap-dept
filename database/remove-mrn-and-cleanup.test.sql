-- Local verification for the two-phase identifier cleanup.
-- Applies database/dept/schema.sql, then restores the live identifier columns
-- so the test matches production before Phase 1.
-- Uses synthetic uuid rows only. Runs Phase 1 and Phase 2 twice.
-- Also exercises rollback after deploy and before Phase 2, when new-client
-- rows have empty identifier defaults.
-- Pure ASCII.

\set ON_ERROR_STOP on

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$roles$;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text
);
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key,
  name text,
  public boolean,
  file_size_limit bigint
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text,
  name text
);
create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$
  select string_to_array(name, '/')
$$;

create schema if not exists vault;
create table if not exists vault.decrypted_secrets (
  name text primary key,
  decrypted_secret text
);

create schema if not exists net;
create table if not exists net._http_response (
  id bigint primary key,
  status_code integer,
  content text
);
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as $$ select 1::bigint $$;

\i database/dept/schema.sql

-- Production still has the identifier columns and their CHECK constraints.
alter table public.fellow_consult add column if not exists mrn3 text not null default '';
alter table public.fellow_report add column if not exists mrn text not null default '';
alter table public.fellow_consult drop constraint if exists fellow_consult_mrn3;
alter table public.fellow_consult
  add constraint fellow_consult_mrn3 check (mrn3 ~ '^[0-9]{3}$');
alter table public.fellow_report drop constraint if exists fellow_report_mrn;
alter table public.fellow_report
  add constraint fellow_report_mrn check (char_length(btrim(mrn)) between 1 and 20);

insert into public.members (id, name, grp, sort) values
  ('m-syn-1', 'Synthetic Fellow', 'fellow', 1);

insert into public.records (id, type, status, member_id, data) values
  ('11111111-1111-4111-8111-111111111101', 'case', 'approved', 'm-syn-1',
   '{"initials":"A.B.","mrn":"SYN-1001","clinic":"demo","notes":"synthetic","nested":{"patient_id":"SYN-P","keep":"yes"},"items":[{"iqama":"SYN-I","ward":"7B"}]}'::jsonb),
  ('11111111-1111-4111-8111-111111111102', 'consult', 'approved', 'm-syn-1',
   '{"initials":"C.D.","mrn3":"123","team":"primary"}'::jsonb),
  ('11111111-1111-4111-8111-111111111103', 'cl', 'approved', 'm-syn-1',
   '{"date":"2027-01-04","national_id":"SYN-N","file_no":"SYN-F","hosp_id":"SYN-H","medical_record":"SYN-M","referral":"synthetic"}'::jsonb);

insert into public.config (key, value) values
  ('activePages', '{"off":["schedule"]}'::jsonb),
  ('activePagesMine', '{"off":[]}'::jsonb),
  ('activePagesSplit', '{"ownerExempt":true}'::jsonb),
  ('pagesSplit', 'true'::jsonb)
on conflict (key) do update set value = excluded.value;

insert into public.fellow_consult (id, member_id, case_date, initials, mrn3, team, notes) values
  ('22222222-2222-4222-8222-222222222201', 'm-syn-1', '2027-01-04', 'E.F.', '456', 'consult', 'synthetic');

insert into public.fellow_report (id, member_id, case_date, mrn, notes) values
  ('22222222-2222-4222-8222-222222222202', 'm-syn-1', '2027-01-05', 'SYN-2002', 'synthetic');

\i database/remove-mrn-phase1-prep.sql
\i database/remove-mrn-phase1-prep.sql

do $phase1$
declare
  leftover int;
  kept int;
begin
  select count(*) into leftover
    from public.records r
   where r.data::text ~* '"(mrn|mrn3|patient|patient_id|national_id|iqama|file_no|file_num|hosp_id|medical_record)"';
  if leftover <> 0 then
    raise exception 'identifier keys remain after phase 1: %', leftover;
  end if;

  select count(*) into kept
    from public.records
   where id = '11111111-1111-4111-8111-111111111101'
     and data ->> 'initials' = 'A.B.'
     and data ->> 'clinic' = 'demo'
     and data -> 'nested' ->> 'keep' = 'yes'
     and data -> 'items' -> 0 ->> 'ward' = '7B';
  if kept <> 1 then
    raise exception 'non-identifier nested fields were not kept';
  end if;

  if exists (
    select 1 from pg_constraint
     where conname in ('fellow_consult_mrn3', 'fellow_report_mrn')
  ) then
    raise exception 'identifier check constraints are still present after phase 1';
  end if;

  -- New client writes omit the identifier columns. Empty defaults must succeed.
  insert into public.fellow_consult (id, member_id, case_date, initials, team, notes) values
    ('22222222-2222-4222-8222-222222222203', 'm-syn-1', '2027-01-06', 'G.H.', 'primary', 'phase1');
  insert into public.fellow_report (id, member_id, case_date, notes) values
    ('22222222-2222-4222-8222-222222222204', 'm-syn-1', '2027-01-07', 'phase1');

  if not exists (
    select 1 from public.config
     where key in ('activePages', 'activePagesMine', 'activePagesSplit', 'pagesSplit')
  ) then
    raise exception 'phase 1 removed Active pages config before deploy';
  end if;
end
$phase1$;

-- Post-deploy, pre-Phase-2 rollback: new-client rows have ''.
\i database/remove-mrn-and-cleanup.rollback.sql

do $rollback$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'fellow_consult' and column_name = 'mrn3'
  ) then
    raise exception 'rollback did not restore fellow_consult.mrn3';
  end if;
  if not exists (
    select 1 from pg_constraint
     where conname = 'fellow_consult_mrn3' and convalidated = false
  ) then
    raise exception 'rollback did not restore fellow_consult_mrn3 as NOT VALID';
  end if;
  if not exists (
    select 1 from pg_constraint
     where conname = 'fellow_report_mrn' and convalidated = false
  ) then
    raise exception 'rollback did not restore fellow_report_mrn as NOT VALID';
  end if;
end
$rollback$;

-- Return to the post-deploy, pre-Phase-2 state, then simulate an old tab write.
alter table public.fellow_consult drop constraint if exists fellow_consult_mrn3;
alter table public.fellow_report drop constraint if exists fellow_report_mrn;

insert into public.records (id, type, status, member_id, data) values
  ('11111111-1111-4111-8111-111111111104', 'case', 'approved', 'm-syn-1',
   '{"initials":"I.J.","mrn":"SYN-3003","clinic":"demo","notes":"old tab"}'::jsonb);

\i database/remove-mrn-phase2-drop.sql
\i database/remove-mrn-phase2-drop.sql

do $phase2$
declare
  leftover int;
begin
  select count(*) into leftover
    from public.records r
   where r.data::text ~* '"(mrn|mrn3|patient|patient_id|national_id|iqama|file_no|file_num|hosp_id|medical_record)"';
  if leftover <> 0 then
    raise exception 'identifier keys remain after phase 2: %', leftover;
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'fellow_consult' and column_name = 'mrn3'
  ) then
    raise exception 'fellow_consult.mrn3 is still present after phase 2';
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'fellow_report' and column_name = 'mrn'
  ) then
    raise exception 'fellow_report.mrn is still present after phase 2';
  end if;

  if exists (
    select 1 from public.config
     where key in ('activePages', 'activePagesMine', 'activePagesSplit', 'pagesSplit')
  ) then
    raise exception 'removed config keys are still present after phase 2';
  end if;
end
$phase2$;
