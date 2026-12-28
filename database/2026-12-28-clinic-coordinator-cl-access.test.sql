-- Local test for database/2026-12-28-clinic-coordinator-cl-access.sql and its rollback.
-- Run from the repository root against an empty scratch database, for example:
--   psql -h /tmp -p 55432 -U postgres -d cl_access_test -f database/2026-12-28-clinic-coordinator-cl-access.test.sql
-- Loads database/dept/schema.sql with small stand-ins for the Supabase auth,
-- storage, vault and net schemas. Placeholder names and example.invalid
-- addresses only. Does not send mail. Pure ASCII.
--
-- Part A: the schema file. Part B: the older base schema the live database was
-- built from, where record_page('cl') is 'cl' and the clCountAdjust check lives
-- in active_pages_guard(). Each part runs the migration twice and the rollback
-- twice.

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
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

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

-- Seed data used by both parts. Run as the owner, before any role switch.
create or replace function pg_temp.seed() returns void
language plpgsql as $$
begin
  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-00000000000a', 'admin@example.invalid'),
    ('00000000-0000-4000-8000-0000000000c1', 'coord.a@example.invalid'),
    ('00000000-0000-4000-8000-0000000000c2', 'coord.b@example.invalid'),
    ('00000000-0000-4000-8000-0000000000c3', 'coord.c@example.invalid'),
    ('00000000-0000-4000-8000-0000000000e1', 'viewer.c@example.invalid'),
    ('00000000-0000-4000-8000-0000000000b1', 'rescoord.a@example.invalid'),
    ('00000000-0000-4000-8000-0000000000a1', 'resident.a@example.invalid'),
    ('00000000-0000-4000-8000-0000000000f1', 'viewer.a@example.invalid')
  on conflict (id) do nothing;
  insert into public.members (id, name, grp, level, pages) values
    ('c-c', 'Dr. C', 'consultant', 'Consultant', null),
    ('r-a', 'Resident A', 'resident', 'R3', null),
    ('st-coord', 'Coordinator A', 'staff', null, null),
    ('st-coord2', 'Coordinator B', 'staff', null, array['schedule', 'oncall']),
    ('st-shared', 'Coordinator C', 'staff', null, array['schedule']),
    ('st-res', 'Resident Coordinator A', 'staff', null, null)
  on conflict (id) do nothing;
  insert into public.profiles (user_id, email, role, member_id) values
    ('00000000-0000-4000-8000-00000000000a', 'admin@example.invalid', 'admin', null),
    ('00000000-0000-4000-8000-0000000000c1', 'coord.a@example.invalid', 'cliniccoord', 'st-coord'),
    ('00000000-0000-4000-8000-0000000000c2', 'coord.b@example.invalid', 'cliniccoord', 'st-coord2'),
    ('00000000-0000-4000-8000-0000000000c3', 'coord.c@example.invalid', 'cliniccoord', 'st-shared'),
    ('00000000-0000-4000-8000-0000000000e1', 'viewer.c@example.invalid', 'viewer', 'st-shared'),
    ('00000000-0000-4000-8000-0000000000b1', 'rescoord.a@example.invalid', 'rescoord', 'st-res'),
    ('00000000-0000-4000-8000-0000000000a1', 'resident.a@example.invalid', 'resident', 'r-a'),
    ('00000000-0000-4000-8000-0000000000f1', 'viewer.a@example.invalid', 'viewer', null)
  on conflict (user_id) do update set role = excluded.role, member_id = excluded.member_id;
  -- The resident coordinator is given Monthly CL Counts by hand. That page
  -- still shows totals only for that role.
  update public.profiles set access_add = array['clcounts']
   where user_id = '00000000-0000-4000-8000-0000000000b1';
  insert into public.config (key, value) values
    ('access', '{"cliniccoord":["schedule","oncall"],"rescoord":["schedule","pres","oncall","leave"]}'::jsonb),
    ('clcover', '{"2026-12":{"consultantId":"c-c","psychologistId":""}}'::jsonb)
  on conflict (key) do update set value = excluded.value;
  insert into public.records (id, type, status, member_id, data, submitted_by) values
    ('10000000-0000-4000-8000-000000000001', 'cl', 'approved', 'r-a',
     '{"date":"2026-12-20","round":"admission","origin":"new","referral":"Placeholder referral A"}',
     '00000000-0000-4000-8000-00000000000a'),
    ('10000000-0000-4000-8000-000000000002', 'cl', 'pending', 'r-a',
     '{"date":"2026-12-21","round":"consultation","referral":"Placeholder pending"}',
     '00000000-0000-4000-8000-0000000000a1'),
    ('10000000-0000-4000-8000-000000000003', 'case', 'approved', 'r-a',
     '{"date":"2026-12-20","initials":"A.B.","clinic":"k1"}',
     '00000000-0000-4000-8000-00000000000a')
  on conflict (id) do nothing;
end $$;

-- Run one statement as an account. Returns the error text, or '' when it worked.
create or replace function pg_temp.try_as(p_uid text, p_sql text) returns text
language plpgsql as $$
declare
  v_err text := '';
begin
  perform set_config('request.jwt.claim.sub', p_uid, true);
  execute 'set local role authenticated';
  begin
    execute p_sql;
  exception when others then
    v_err := coalesce(nullif(sqlerrm, ''), 'error');
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return v_err;
end $$;

-- Count rows an account can see.
create or replace function pg_temp.count_as(p_uid text, p_sql text) returns bigint
language plpgsql as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claim.sub', p_uid, true);
  execute 'set local role authenticated';
  execute p_sql into n;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return n;
end $$;

\echo 'Part A: database/dept/schema.sql'
\i database/dept/schema.sql
-- The schema file already carries this change. The rollback takes it back to
-- the earlier rules first (no record of the earlier text exists here).
\i database/2026-12-28-clinic-coordinator-cl-access-rollback.sql
select pg_temp.seed();

\set ADMIN '00000000-0000-4000-8000-00000000000a'
\set COORD '00000000-0000-4000-8000-0000000000c1'
\set COORD2 '00000000-0000-4000-8000-0000000000c2'
\set RESCOORD '00000000-0000-4000-8000-0000000000b1'
\set RESIDENT '00000000-0000-4000-8000-0000000000a1'
\set VIEWER '00000000-0000-4000-8000-0000000000f1'

do $before$
declare
  e text;
begin
  if pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''') <> 0 then
    raise exception 'before: the clinic coordinator already reads CL rows';
  end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{"2026-12":{"admission":1,"consultation":0}}'') on conflict (key) do update set value = excluded.value');
  if e = '' then
    raise exception 'before: the clinic coordinator could already change the CL numbers';
  end if;
end
$before$;

\i database/2026-12-28-clinic-coordinator-cl-access.sql
\i database/2026-12-28-clinic-coordinator-cl-access.sql

do $saved$
declare
  v jsonb;
  pages text[];
begin
  select value into v from public.config where key = 'access';
  if v -> 'cliniccoord' is distinct from '["schedule","oncall","clcounts"]'::jsonb then
    raise exception 'access list for cliniccoord: %', v -> 'cliniccoord';
  end if;
  if v -> 'rescoord' is distinct from '["schedule","pres","oncall","leave"]'::jsonb then
    raise exception 'access list for rescoord changed: %', v -> 'rescoord';
  end if;
  select m.pages into pages from public.members m where m.id = 'st-coord2';
  if pages is distinct from array['schedule', 'oncall', 'clcounts'] then
    raise exception 'members.pages for a coordinator: %', pages;
  end if;
  select m.pages into pages from public.members m where m.id = 'st-shared';
  if pages is distinct from array['schedule'] then
    raise exception 'a person who also has a viewer account gained a page: %', pages;
  end if;
  if (select count(*) from private.cl_coord_access_undo where kind in ('access_list', 'member_pages')) <> 2 then
    raise exception 'undo rows: %', (select string_agg(kind || ':' || target, ', ') from private.cl_coord_access_undo);
  end if;
end
$saved$;

do $coord$
declare
  e text;
  n bigint;
  r public.records;
  adj jsonb;
begin
  -- Reads: the approved CL row, not the pending one, not other types.
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''');
  if n <> 1 then raise exception 'coordinator CL rows visible: %', n; end if;
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type <> ''cl''');
  if n <> 0 then raise exception 'coordinator sees other record types: %', n; end if;
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c2', 'select count(*) from public.records where type = ''cl''');
  if n <> 1 then raise exception 'coordinator with a saved page list reads CL rows: %', n; end if;
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select coalesce(sum(n), 0) from public.cl_new_counts()');
  if n <> 1 then raise exception 'coordinator month totals: %', n; end if;

  assert pg_temp.count_as('00000000-0000-4000-8000-0000000000c3', 'select count(*) from public.records where type = ''cl''') = 1;
  assert pg_temp.count_as('00000000-0000-4000-8000-0000000000e1', 'select count(*) from public.records where type = ''cl''') = 0;

  -- Add a CL case, the way S.saveRecord upserts it.
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.records (id, type, member_id, data, status, decided_at, decided_by) values (''10000000-0000-4000-8000-0000000000c1'', ''cl'', ''r-a'', ''{"date":"2026-12-22","round":"consultation","origin":"new","referral":"Placeholder referral B"}'', ''approved'', now(), ''00000000-0000-4000-8000-00000000000a'') on conflict (id) do update set type = excluded.type, member_id = excluded.member_id, data = excluded.data, status = excluded.status, decided_at = excluded.decided_at, decided_by = excluded.decided_by');
  if e <> '' then raise exception 'coordinator could not add a CL case: %', e; end if;
  select * into r from public.records where id = '10000000-0000-4000-8000-0000000000c1';
  if r.submitted_by is distinct from '00000000-0000-4000-8000-0000000000c1'::uuid
     or r.decided_by is distinct from '00000000-0000-4000-8000-0000000000c1'::uuid
     or r.decided_at is null then
    raise exception 'audit columns on a coordinator insert: % % %', r.submitted_by, r.decided_by, r.decided_at;
  end if;

  -- Edit the admin's CL row (upsert path). The original creator stays.
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.records (id, type, member_id, data, status, decided_at, decided_by) values (''10000000-0000-4000-8000-000000000001'', ''cl'', ''r-a'', ''{"date":"2026-12-20","round":"consultation","origin":"new","referral":"Edited referral"}'', ''approved'', now(), ''00000000-0000-4000-8000-00000000000a'') on conflict (id) do update set type = excluded.type, member_id = excluded.member_id, data = excluded.data, status = excluded.status, decided_at = excluded.decided_at, decided_by = excluded.decided_by');
  if e <> '' then raise exception 'coordinator could not edit a CL case: %', e; end if;
  select * into r from public.records where id = '10000000-0000-4000-8000-000000000001';
  if r.data ->> 'referral' <> 'Edited referral' or r.data ->> 'round' <> 'consultation' then
    raise exception 'edit not saved: %', r.data;
  end if;
  if r.submitted_by is distinct from '00000000-0000-4000-8000-00000000000a'::uuid
     or r.decided_by is distinct from '00000000-0000-4000-8000-0000000000c1'::uuid then
    raise exception 'audit columns on a coordinator edit: % %', r.submitted_by, r.decided_by;
  end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'update public.records set submitted_by = ''00000000-0000-4000-8000-0000000000f1'' where id = ''10000000-0000-4000-8000-000000000001''');
  if (select submitted_by from public.records where id = '10000000-0000-4000-8000-000000000001') is distinct from '00000000-0000-4000-8000-00000000000a'::uuid then
    raise exception 'coordinator rewrote who added a CL case';
  end if;

  -- Not allowed: other types, pending rows, turning a CL row into another type.
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.records (id, type, member_id, data, status) values (''10000000-0000-4000-8000-0000000000c2'', ''case'', ''r-a'', ''{}'', ''approved'')');
  if e = '' then raise exception 'coordinator added a case row'; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.records (id, type, member_id, data, status) values (''10000000-0000-4000-8000-0000000000c3'', ''cl'', ''r-a'', ''{}'', ''pending'')');
  if e = '' then raise exception 'coordinator added a pending CL row'; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'update public.records set type = ''case'' where id = ''10000000-0000-4000-8000-0000000000c1''');
  if e = '' then raise exception 'coordinator turned a CL row into another type'; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'update public.records set data = ''{"initials":"Z.Z."}'' where id = ''10000000-0000-4000-8000-000000000003''');
  if (select data ->> 'initials' from public.records where id = '10000000-0000-4000-8000-000000000003') <> 'A.B.' then
    raise exception 'coordinator changed a case row';
  end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'delete from public.records where id = ''10000000-0000-4000-8000-000000000002''');
  if not exists (select 1 from public.records where id = '10000000-0000-4000-8000-000000000002') then
    raise exception 'coordinator deleted a pending CL row';
  end if;

  -- Delete a CL case (the Delete button in the edit form).
  insert into public.records (id, type, status, member_id, data)
  values ('10000000-0000-4000-8000-0000000000d1', 'cl', 'approved', 'r-a', '{"date":"2026-12-23","referral":"To delete"}');
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'delete from public.records where id = ''10000000-0000-4000-8000-0000000000d1''');
  if e <> '' or exists (select 1 from public.records where id = '10000000-0000-4000-8000-0000000000d1') then
    raise exception 'coordinator could not delete a CL case: %', e;
  end if;

  -- Choose (clcover) and Edit numbers (clCountAdjust), as S.saveCfg upserts them.
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clcover'', ''{"2026-12":{"consultantId":"c-c","psychologistId":"ah-x"}}'') on conflict (key) do update set value = excluded.value');
  if e <> '' then raise exception 'coordinator could not save clcover: %', e; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{"2026-12":{"admission":2,"consultation":"x"},"bad":{"admission":5}}'') on conflict (key) do update set value = excluded.value');
  if e <> '' then raise exception 'coordinator could not save clCountAdjust: %', e; end if;
  select value into adj from public.config where key = 'clCountAdjust';
  if adj is distinct from '{"2026-12":{"admission":2,"consultation":0}}'::jsonb then
    raise exception 'clCountAdjust cleanup changed: %', adj;
  end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clcover'', ''"text"'') on conflict (key) do update set value = excluded.value');
  if e = '' then raise exception 'coordinator saved clcover that is not an object'; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''settings'', ''{"dept":"X"}'') on conflict (key) do update set value = excluded.value');
  if e = '' then raise exception 'coordinator wrote config.settings'; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''access'', ''{"cliniccoord":["settings"]}'') on conflict (key) do update set value = excluded.value');
  if e = '' then raise exception 'coordinator wrote config.access'; end if;
  if (select value -> 'cliniccoord' from public.config where key = 'access') is distinct from '["schedule","oncall","clcounts"]'::jsonb then
    raise exception 'config.access changed by the coordinator';
  end if;
end
$coord$;

do $others$
declare
  e text;
  n bigint;
  who text;
begin
  -- Resident coordinator: totals only, even with the page given by hand.
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000b1', 'select count(*) from public.records where type = ''cl''');
  if n <> 0 then raise exception 'rescoord reads CL rows: %', n; end if;
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000b1', 'select coalesce(sum(n), 0) from public.cl_new_counts()');
  if n <> 2 then raise exception 'rescoord month totals changed: %', n; end if;
  foreach who in array array['00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000f1'] loop
    n := pg_temp.count_as(who, 'select count(*) from public.records where type = ''cl''');
    if n <> 0 then raise exception '% reads CL rows: %', who, n; end if;
    e := pg_temp.try_as(who,
      'insert into public.records (id, type, member_id, data, status) values (gen_random_uuid(), ''cl'', ''r-a'', ''{}'', ''approved'')');
    if e = '' then raise exception '% added a CL case', who; end if;
    e := pg_temp.try_as(who,
      'insert into public.config (key, value) values (''clcover'', ''{}'') on conflict (key) do update set value = excluded.value');
    if e = '' then raise exception '% saved clcover', who; end if;
    e := pg_temp.try_as(who,
      'insert into public.config (key, value) values (''clCountAdjust'', ''{}'') on conflict (key) do update set value = excluded.value');
    if e = '' then raise exception '% saved clCountAdjust', who; end if;
  end loop;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000b1',
    'update public.records set data = ''{}'' where type = ''cl''');
  if exists (select 1 from public.records where type = 'cl' and data = '{}'::jsonb) then
    raise exception 'rescoord changed a CL row';
  end if;

  -- A closed page or a lock closes the access.
  update public.profiles set access_remove = array['clcounts'] where user_id = '00000000-0000-4000-8000-0000000000c1';
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''');
  if n <> 0 then raise exception 'coordinator with Monthly CL Counts closed reads CL rows'; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{}'') on conflict (key) do update set value = excluded.value');
  if e = '' then raise exception 'coordinator with the page closed saved clCountAdjust'; end if;
  update public.profiles set access_remove = '{}', locked = true where user_id = '00000000-0000-4000-8000-0000000000c1';
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''');
  if n <> 0 then raise exception 'locked coordinator reads CL rows'; end if;
  update public.profiles set locked = false where user_id = '00000000-0000-4000-8000-0000000000c1';

  -- anon gets nothing.
  if has_table_privilege('anon', 'public.records', 'select') or has_table_privilege('anon', 'public.config', 'insert') then
    raise exception 'anon has table rights';
  end if;
  if has_function_privilege('authenticated', 'public.records_cl_stamp()', 'execute')
     or has_function_privilege('anon', 'public.records_cl_stamp()', 'execute') then
    raise exception 'records_cl_stamp is executable by an API role';
  end if;
  if has_table_privilege('authenticated', 'private.cl_coord_access_undo', 'select') then
    raise exception 'the undo table is readable';
  end if;
end
$others$;

\i database/2026-12-28-clinic-coordinator-cl-access-rollback.sql
\i database/2026-12-28-clinic-coordinator-cl-access-rollback.sql

do $after$
declare
  e text;
  n bigint;
  pages text[];
begin
  if (select value -> 'cliniccoord' from public.config where key = 'access') is distinct from '["schedule","oncall"]'::jsonb then
    raise exception 'rollback: access list %', (select value -> 'cliniccoord' from public.config where key = 'access');
  end if;
  select m.pages into pages from public.members m where m.id = 'st-coord2';
  if pages is distinct from array['schedule', 'oncall'] then
    raise exception 'rollback: members.pages %', pages;
  end if;
  assert not exists (select from public.profiles where role='cliniccoord' and 'clcounts'=any(access_add));
  if to_regclass('private.cl_coord_access_undo') is not null then
    raise exception 'rollback: undo table still there';
  end if;
  if exists (select 1 from pg_policies where policyname like '%cl_coord%') then
    raise exception 'rollback: policies remain';
  end if;
  if to_regprocedure('public.records_cl_stamp()') is not null then
    raise exception 'rollback: records_cl_stamp remains';
  end if;
  if position('cl-coord-access-2026-12-28' in (select prosrc from pg_proc where oid = 'public.cl_count_adjust_guard()'::regprocedure)) > 0 then
    raise exception 'rollback: cl_count_adjust_guard not restored';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'config_cl_count_adjust' and tgrelid = 'public.config'::regclass) then
    raise exception 'rollback: the schema trigger config_cl_count_adjust was dropped';
  end if;
  -- Access list without clcounts again: give the page back by hand to test the rules alone.
  update public.profiles set access_add = array['clcounts'] where user_id = '00000000-0000-4000-8000-0000000000c1';
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''');
  if n <> 0 then raise exception 'rollback: coordinator still reads CL rows'; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{}'') on conflict (key) do update set value = excluded.value');
  if e = '' then raise exception 'rollback: coordinator still saves clCountAdjust'; end if;
  if not exists (select 1 from public.records where id = '10000000-0000-4000-8000-0000000000c1' and status = 'approved') then
    raise exception 'rollback removed a CL case the coordinator added';
  end if;
end
$after$;

\i database/2026-12-28-clinic-coordinator-cl-access.sql
do $$ begin
  assert pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''') > 0;
end $$;
\echo 'Part A ok'

\echo 'Part B: older base schema (record_page cl, active_pages_guard)'
drop schema public cascade;
create schema public;
grant usage on schema public to anon, authenticated;
drop table if exists private.cl_coord_access_undo;
\i database/dept/schema.sql
\i database/2026-12-28-clinic-coordinator-cl-access-rollback.sql

-- The live database was built from an older base schema. Its records rules
-- map type cl to the old CL Round page, and active_pages_guard() checks
-- clCountAdjust (copied from that schema). There is no cl_count_adjust_guard.
create or replace function public.record_page(p_type text) returns text
language sql immutable as $$
  select case p_type
    when 'case' then 'cases'
    when 'cl' then 'cl'
    when 'consult' then 'consults'
    when 'clinicnew' then 'clinicnew'
    when 'leave' then 'leave'
    when 'topic' then 'pres'
    else ''
  end;
$$;
drop trigger if exists config_cl_count_adjust on public.config;
drop function if exists public.cl_count_adjust_guard();
create or replace function public.active_pages_guard() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $function$
begin
  if new.key = 'clCountAdjust' then
    if auth.uid() is not null and not exists (
      select 1 from public.profiles
       where user_id = auth.uid() and role = 'admin' and not coalesce(locked, false)
    ) then
      raise exception 'Only the admin can change the monthly CL counts.' using errcode = '42501';
    end if;
    if jsonb_typeof(new.value) is distinct from 'object' then
      new.value := '{}'::jsonb;
      return new;
    end if;
    select coalesce(jsonb_object_agg(q.k, jsonb_build_object('admission', q.a, 'consultation', q.c)), '{}'::jsonb)
      into new.value
      from (
        select e.key as k,
               case when coalesce(e.value->>'admission', '') ~ '^-?\d{1,6}$'
                    then least(greatest((e.value->>'admission')::integer, -100000), 100000)
                    else 0 end as a,
               case when coalesce(e.value->>'consultation', '') ~ '^-?\d{1,6}$'
                    then least(greatest((e.value->>'consultation')::integer, -100000), 100000)
                    else 0 end as c
          from jsonb_each(new.value) as e
         where e.key ~ '^\d{4}-(0[1-9]|1[0-2])$'
           and jsonb_typeof(e.value) = 'object'
      ) q
     where q.a <> 0 or q.c <> 0;
    new.value := coalesce(new.value, '{}'::jsonb);
    return new;
  end if;
  if new.key is distinct from 'activePages' and new.key is distinct from 'activePagesMine' then
    return new;
  end if;
  if jsonb_typeof(new.value) is distinct from 'object'
     or jsonb_typeof(new.value -> 'off') is distinct from 'array' then
    new.value := '{"off":[]}'::jsonb;
    return new;
  end if;
  new.value := jsonb_build_object('off', coalesce((
    select jsonb_agg(distinct item)
      from jsonb_array_elements_text(new.value -> 'off') as u(item)
     where item is distinct from 'settings' and item <> ''
  ), '[]'::jsonb));
  return new;
end $function$;
create trigger active_pages_guard
  before insert or update of value on public.config
  for each row execute function public.active_pages_guard();

select pg_temp.seed();

do $before_b$
begin
  if pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{}'') on conflict (key) do update set value = excluded.value') = '' then
    raise exception 'part B before: coordinator saved clCountAdjust';
  end if;
end
$before_b$;

\i database/2026-12-28-clinic-coordinator-cl-access.sql
\i database/2026-12-28-clinic-coordinator-cl-access.sql

do $mid_b$
declare
  e text;
  n bigint;
  adj jsonb;
  pages jsonb;
begin
  if (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'active_pages_guard') not ilike '%clCountAdjust%' then
    raise exception 'part B: active_pages_guard trigger was not limited';
  end if;
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''');
  if n <> 1 then raise exception 'part B: coordinator CL rows visible: %', n; end if;
  n := pg_temp.count_as('00000000-0000-4000-8000-0000000000b1', 'select count(*) from public.records where type = ''cl''');
  if n <> 0 then raise exception 'part B: rescoord reads CL rows: %', n; end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{"2026-11":{"admission":"3","consultation":-2}}'') on conflict (key) do update set value = excluded.value');
  if e <> '' then raise exception 'part B: coordinator could not save clCountAdjust: %', e; end if;
  select value into adj from public.config where key = 'clCountAdjust';
  if adj is distinct from '{"2026-11":{"admission":3,"consultation":-2}}'::jsonb then
    raise exception 'part B: clCountAdjust cleanup: %', adj;
  end if;
  e := pg_temp.try_as('00000000-0000-4000-8000-0000000000b1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{}'') on conflict (key) do update set value = excluded.value');
  if e = '' then raise exception 'part B: rescoord saved clCountAdjust'; end if;
  -- active_pages_guard still cleans its own keys.
  insert into public.config (key, value) values ('activePages', '{"off":["settings","pres","pres",""]}')
  on conflict (key) do update set value = excluded.value;
  select value into pages from public.config where key = 'activePages';
  if pages is distinct from '{"off":["pres"]}'::jsonb then
    raise exception 'part B: activePages cleanup changed: %', pages;
  end if;
  delete from public.config where key = 'activePages';
end
$mid_b$;

\i database/2026-12-28-clinic-coordinator-cl-access-rollback.sql
\i database/2026-12-28-clinic-coordinator-cl-access-rollback.sql

do $after_b$
begin
  if (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'active_pages_guard') ilike '%when%' then
    raise exception 'part B rollback: active_pages_guard trigger not restored';
  end if;
  if to_regprocedure('public.cl_count_adjust_guard()') is not null
     or exists (select 1 from pg_trigger where tgname = 'config_cl_count_adjust') then
    raise exception 'part B rollback: objects created by the migration remain';
  end if;
  if pg_temp.try_as('00000000-0000-4000-8000-0000000000c1',
    'insert into public.config (key, value) values (''clCountAdjust'', ''{}'') on conflict (key) do update set value = excluded.value') = '' then
    raise exception 'part B rollback: coordinator still saves clCountAdjust';
  end if;
  if (select value -> 'cliniccoord' from public.config where key = 'access') is distinct from '["schedule","oncall"]'::jsonb then
    raise exception 'part B rollback: access list';
  end if;
end
$after_b$;

\i database/2026-12-28-clinic-coordinator-cl-access.sql
do $$ begin
  assert pg_temp.count_as('00000000-0000-4000-8000-0000000000c1', 'select count(*) from public.records where type = ''cl''') > 0;
end $$;
\echo 'Part B ok'
\echo 'clinic coordinator CL access ok'
