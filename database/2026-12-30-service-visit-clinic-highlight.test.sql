-- Local test for database/2026-12-30-service-visit-clinic-highlight.sql and its rollback.
-- Run from the repository root against an empty scratch database, for example:
--   psql -d svc_marks_test -f database/2026-12-30-service-visit-clinic-highlight.test.sql
-- Loads database/dept/schema.sql with small stand-ins for the Supabase auth,
-- storage, vault and net schemas. Placeholder names and example.invalid
-- addresses only. Does not send mail. Pure ASCII.
-- Applies the migration twice, rolls it back, and applies it again.
-- Confirms anon cannot call the function.

\set ON_ERROR_STOP on
\set QUIET on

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
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;

create schema if not exists storage;
create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$ select string_to_array(name, '/') $$;

create schema if not exists vault;
create table if not exists vault.decrypted_secrets (name text primary key, decrypted_secret text);

create schema if not exists net;
create table if not exists net._http_response (id bigint primary key, status_code integer, content text);
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as $$ select 1::bigint $$;

\i database/dept/schema.sql

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'admin@example.invalid'),
  ('00000000-0000-4000-8000-0000000000a1', 'resident.a@example.invalid'),
  ('00000000-0000-4000-8000-0000000000c1', 'coord.a@example.invalid'),
  ('00000000-0000-4000-8000-0000000000f1', 'viewer.a@example.invalid'),
  ('00000000-0000-4000-8000-0000000000b1', 'pending.a@example.invalid'),
  ('00000000-0000-4000-8000-0000000000d1', 'locked.a@example.invalid')
on conflict (id) do nothing;

insert into public.members (id, name, grp, level, pages) values
  ('c-c', 'Dr. C', 'consultant', 'Consultant', null),
  ('r-a', 'Resident A', 'resident', 'R3', null),
  ('r-b', 'Resident B', 'resident', 'R4', null),
  ('st-coord', 'Coordinator A', 'staff', null, null)
on conflict (id) do nothing;

insert into public.profiles (user_id, email, role, member_id) values
  ('00000000-0000-4000-8000-00000000000a', 'admin@example.invalid', 'admin', null),
  ('00000000-0000-4000-8000-0000000000a1', 'resident.a@example.invalid', 'resident', 'r-a'),
  ('00000000-0000-4000-8000-0000000000c1', 'coord.a@example.invalid', 'cliniccoord', 'st-coord'),
  ('00000000-0000-4000-8000-0000000000f1', 'viewer.a@example.invalid', 'viewer', null),
  ('00000000-0000-4000-8000-0000000000b1', 'pending.a@example.invalid', 'pending', null),
  ('00000000-0000-4000-8000-0000000000d1', 'locked.a@example.invalid', 'resident', 'r-b')
on conflict (user_id) do update set role = excluded.role, member_id = excluded.member_id;

update public.profiles set locked = true
 where user_id = '00000000-0000-4000-8000-0000000000d1';

insert into public.training_services (id, name, sort) values
  ('svc-a', 'Service A', 1),
  ('svc-b', 'Service B', 2)
on conflict (id) do nothing;

insert into public.resident_service_visits
  (id, member_id, service_id, visit_date, half, excused_clinic, status, note)
values
  ('20000000-0000-4000-8000-000000000001', 'r-a', 'svc-a', '2026-12-20', 'AM', 'k1', 'planned', 'Private note A'),
  ('20000000-0000-4000-8000-000000000002', 'r-b', 'svc-a', '2026-12-21', 'PM', 'k2', 'done', 'Private note B'),
  ('20000000-0000-4000-8000-000000000003', 'r-a', 'svc-a', '2026-12-22', 'AM', 'k1', 'cancelled', 'Private note C'),
  ('20000000-0000-4000-8000-000000000004', 'r-b', 'svc-b', '2026-12-28', 'AM', 'k1', 'planned', 'Private note D')
on conflict (id) do nothing;

create or replace function pg_temp.try_as(p_uid text, p_role text, p_sql text) returns text
language plpgsql as $$
declare
  v_err text := '';
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
  exception when others then
    v_err := coalesce(nullif(sqlerrm, ''), 'error');
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return v_err;
end $$;

create or replace function pg_temp.marks_as(p_uid text, p_from date, p_to date)
returns table (visit_date date, half text, member_id text, excused_clinic text, service_id text)
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_uid, true);
  execute 'set local role authenticated';
  return query select * from public.service_visit_clinic_marks(p_from, p_to);
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

\i database/2026-12-30-service-visit-clinic-highlight.sql
\i database/2026-12-30-service-visit-clinic-highlight.sql

do $applied$
declare
  n int;
  cols text;
  e text;
begin
  if to_regprocedure('public.service_visit_clinic_marks(date, date)') is null then
    raise exception 'function missing after apply';
  end if;
  if not has_function_privilege('authenticated', 'public.service_visit_clinic_marks(date, date)', 'execute') then
    raise exception 'authenticated cannot execute';
  end if;
  if has_function_privilege('anon', 'public.service_visit_clinic_marks(date, date)', 'execute')
     or has_function_privilege('public', 'public.service_visit_clinic_marks(date, date)', 'execute') then
    raise exception 'anon or public can execute';
  end if;

  select pg_catalog.pg_get_function_result(p.oid) into cols
    from pg_proc p
   where p.oid = 'public.service_visit_clinic_marks(date, date)'::regprocedure;
  if cols is distinct from 'TABLE(visit_date date, half text, member_id text, excused_clinic text, service_id text)' then
    raise exception 'return columns: %', cols;
  end if;

  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-00000000000a', '2026-12-20', '2026-12-24');
  if n <> 2 then raise exception 'admin marks in week: %', n; end if;
  if exists (
    select 1 from pg_temp.marks_as('00000000-0000-4000-8000-00000000000a', '2026-12-20', '2026-12-24')
     where member_id = 'r-a' and visit_date = '2026-12-22'
  ) then
    raise exception 'cancelled visit was returned';
  end if;
  if not exists (
    select 1 from pg_temp.marks_as('00000000-0000-4000-8000-0000000000a1', '2026-12-20', '2026-12-24')
     where visit_date = '2026-12-20' and half = 'AM' and member_id = 'r-a'
       and excused_clinic = 'k1' and service_id = 'svc-a'
  ) then
    raise exception 'resident with schedule cannot read marks';
  end if;
  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000c1', '2026-12-20', '2026-12-24');
  if n <> 2 then raise exception 'clinic coordinator marks: %', n; end if;
  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000f1', '2026-12-20', '2026-12-24');
  if n <> 2 then raise exception 'viewer marks: %', n; end if;
  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000b1', '2026-12-20', '2026-12-24');
  if n <> 0 then raise exception 'pending account read marks: %', n; end if;
  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000d1', '2026-12-20', '2026-12-24');
  if n <> 0 then raise exception 'locked account read marks: %', n; end if;

  update public.profiles
     set access_remove = array[
       'schedule', 'clinicnew', 'leave', 'cases', 'oncall', 'clcounts',
       'people', 'rosters', 'consults'
     ]
   where user_id = '00000000-0000-4000-8000-0000000000a1';
  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000a1', '2026-12-20', '2026-12-24');
  if n <> 0 then raise exception 'account without schedule pages read marks: %', n; end if;
  update public.profiles set access_remove = '{}', access_add = '{}'
   where user_id = '00000000-0000-4000-8000-0000000000a1';

  e := pg_temp.try_as('', 'anon',
    'select count(*) from public.service_visit_clinic_marks(''2026-12-20'', ''2026-12-24'')');
  if e = '' then
    raise exception 'anon called service_visit_clinic_marks';
  end if;
end
$applied$;

-- Each page that opens a schedule read policy must also open the marks.
do $pages$
declare
  page text;
  n int;
  allowed text[] := array[
    'schedule', 'clinicnew', 'leave', 'cases', 'oncall', 'clcounts',
    'people', 'rosters', 'consults'
  ];
  closed text[] := array[
    'schedule', 'clinicnew', 'leave', 'cases', 'oncall', 'clcounts',
    'people', 'rosters', 'consults', 'pres', 'mine', 'fellow',
    'fellowleave', 'fellowconsult', 'fellowreport', 'fellowscreen', 'svc'
  ];
begin
  foreach page in array allowed loop
    update public.profiles
       set access_add = array[page],
           access_remove = array(select p from unnest(closed) p where p <> page)
     where user_id = '00000000-0000-4000-8000-0000000000f1';
    perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f1', true);
    if not (
      public.app_page_any(array['schedule','clinicnew','leave','cases','oncall','clcounts'])
      or public.config_key_open('clinics')
      or public.config_key_open('fixed')
      or public.config_key_open('groupTherapy')
      or public.config_key_open('rosters')
    ) then
      raise exception 'page % does not open a schedule read policy', page;
    end if;
    perform set_config('request.jwt.claim.sub', '', true);
    select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000f1', '2026-12-20', '2026-12-24');
    if n <> 2 then
      raise exception 'page % should read marks, got %', page, n;
    end if;
  end loop;

  update public.profiles
     set access_add = array['pres'],
         access_remove = closed
   where user_id = '00000000-0000-4000-8000-0000000000f1';
  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000f1', '2026-12-20', '2026-12-24');
  if n <> 0 then
    raise exception 'Monday activities alone read marks: %', n;
  end if;

  update public.profiles
     set access_add = '{}', access_remove = '{}'
   where user_id = '00000000-0000-4000-8000-0000000000f1';
end
$pages$;

do $resident_table$
declare
  n bigint;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
  execute 'set local role authenticated';
  select count(*) into n from public.resident_service_visits;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  if n <> 0 then
    raise exception 'resident read resident_service_visits: %', n;
  end if;
end
$resident_table$;

\i database/2026-12-30-service-visit-clinic-highlight-rollback.sql
\i database/2026-12-30-service-visit-clinic-highlight-rollback.sql

do $rolled$
begin
  if to_regprocedure('public.service_visit_clinic_marks(date, date)') is not null then
    raise exception 'rollback left the function in place';
  end if;
  if not exists (select 1 from public.resident_service_visits where id = '20000000-0000-4000-8000-000000000001') then
    raise exception 'rollback removed a visit row';
  end if;
end
$rolled$;

\i database/2026-12-30-service-visit-clinic-highlight.sql

do $reapplied$
declare
  n int;
  e text;
begin
  select count(*) into n from pg_temp.marks_as('00000000-0000-4000-8000-0000000000a1', '2026-12-20', '2026-12-24');
  if n <> 2 then raise exception 'reapply: resident marks %', n; end if;
  e := pg_temp.try_as('', 'anon',
    'select count(*) from public.service_visit_clinic_marks(''2026-12-20'', ''2026-12-24'')');
  if e = '' then
    raise exception 'reapply: anon called service_visit_clinic_marks';
  end if;
end
$reapplied$;

\echo 'service visit clinic highlight ok'
