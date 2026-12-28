-- Clinic coordinator: full Monthly CL Counts (2026-12-28).
-- Apply only with the owner's approval, on top of the current department
-- database. Safe to run again. Pure ASCII. Does not send email and does not
-- change reminder, email, cron or test-mode settings.
--
-- Before: the clinic coordinator (role cliniccoord) saw only the month totals.
-- records_read kept type cl rows away from cliniccoord and rescoord, only the
-- admin could write records of type cl, and only the admin could write
-- config.clcover and config.clCountAdjust.
--
-- After: an unlocked clinic coordinator who can open Monthly CL Counts
-- (app_page('clcounts')) has the admin's controls on that page:
--   * reads approved CL case rows (the case list for the month);
--   * adds, edits and deletes CL case rows (type cl, status approved);
--   * saves config.clcover (Choose: covering consultant and psychologist);
--   * saves config.clCountAdjust (Edit numbers).
-- Nothing else changes for that role: no other record type, no other config
-- key, no pending rows, and no other page.
-- The resident coordinator (rescoord) and every other role are unchanged.
-- anon gets nothing.
--
-- How:
--   * Four new permissive policies on public.records, all limited to
--     type = 'cl', role cliniccoord and app_page('clcounts'). records_read,
--     records_insert, records_update and records_delete are not replaced, so
--     their branches for other roles stay exactly as they are live. (On the
--     live database those policies differ from database/dept/schema.sql.)
--     records_read still names cliniccoord in its own "not (type = 'cl' ...)"
--     clauses. Postgres ORs permissive policies, so the new policy is what
--     opens CL rows to that role; rescoord stays excluded.
--   * record_page('cl') is not changed. On the live database it returns 'cl'
--     (the old CL Round page); in database/dept/schema.sql it returns ''.
--     Either way the new policies check 'clcounts' themselves.
--   * public.records_cl_stamp(), a before insert or update trigger: when an
--     account other than the admin writes a CL row, the audit columns come
--     from the session (decided_by and decided_at are that account and now;
--     an edit keeps the original submitted_by and submitted_at).
--   * Two new permissive policies on public.config for the keys clcover and
--     clCountAdjust only, same role and page check. config_admin is unchanged.
--   * public.cl_count_adjust_guard() lets the clinic coordinator (with that
--     page) save clCountAdjust as well as the admin. The number cleanup is the
--     same as before. On a database built from the older base schema the
--     clCountAdjust check lives in public.active_pages_guard(); that trigger
--     gets "when (new.key is distinct from 'clCountAdjust')" so the
--     config_cl_count_adjust trigger does that check instead. The
--     active_pages_guard() function itself is not replaced.
--   * app_role_has_page already opens clcounts for cliniccoord on both the
--     live definition and the schema file, so it is not replaced.
--   * Saved page lists: a saved config.access list for cliniccoord, or a
--     members.pages list of a person whose accounts are clinic coordinator
--     accounts, gains 'clcounts' when it is missing. Nothing is removed.
--     Each change is written to private.cl_coord_access_undo so the rollback
--     removes exactly what this file added.
--
-- Rollback: database/2026-12-28-clinic-coordinator-cl-access-rollback.sql

begin;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

do $pre$
begin
  if to_regclass('public.records') is null
     or to_regclass('public.config') is null
     or to_regclass('public.profiles') is null
     or to_regclass('public.members') is null
     or to_regprocedure('public.app_role()') is null
     or to_regprocedure('public.app_page(text)') is null then
    raise exception 'Apply database/dept/schema.sql (the department schema) first.';
  end if;
end
$pre$;

create schema if not exists private;

-- ---------------------------------------------------------------- what the rollback undoes
-- kind 'access_list': clcounts was appended to config.access -> target.
-- kind 'member_pages': clcounts was appended to members.pages of member target.
-- kind 'profile_page': clcounts was appended only to the coordinator account.
-- kind 'object': detail is the definition this file replaced, or null when
-- this file created the object.
create table if not exists private.cl_coord_access_undo (
  kind     text not null check (kind in ('access_list', 'member_pages', 'profile_page', 'object')),
  target   text not null,
  detail   text,
  added_at timestamptz not null default now(),
  primary key (kind, target)
);

alter table private.cl_coord_access_undo enable row level security;
revoke all on private.cl_coord_access_undo from public, anon, authenticated;

comment on table private.cl_coord_access_undo is
  'What database/2026-12-28-clinic-coordinator-cl-access.sql added, so its rollback removes exactly that. No API role can read it.';


-- ---------------------------------------------------------------- CL case rows
drop policy if exists records_cl_coord_read on public.records;
create policy records_cl_coord_read on public.records for select to authenticated
  using (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists records_cl_coord_insert on public.records;
create policy records_cl_coord_insert on public.records for insert to authenticated
  with check (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists records_cl_coord_update on public.records;
create policy records_cl_coord_update on public.records for update to authenticated
  using (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  )
  with check (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists records_cl_coord_delete on public.records;
create policy records_cl_coord_delete on public.records for delete to authenticated
  using (
    type = 'cl'
    and status = 'approved'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

comment on policy records_cl_coord_read on public.records is
  'Clinic coordinator with Monthly CL Counts open: approved CL case rows. Other roles use records_read.';


-- Audit columns for a CL row written by an account other than the admin.
-- The admin path, and SQL with no session, are left as they are.
create or replace function public.records_cl_stamp() returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- cl-coord-access-2026-12-28
  if auth.uid() is null or public.app_role() is not distinct from 'admin' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.type = 'cl' and new.status = 'approved' then
      new.decided_by := auth.uid();
      new.decided_at := now();
    end if;
  elsif old.type = 'cl' or new.type = 'cl' then
    new.submitted_by := old.submitted_by;
    new.submitted_at := old.submitted_at;
    new.decided_by := auth.uid();
    new.decided_at := now();
    new.decision_note := old.decision_note;
  end if;
  return new;
end $$;

revoke all on function public.records_cl_stamp() from public, anon, authenticated;

-- Runs after records_audit_guard (triggers fire in name order).
drop trigger if exists records_cl_stamp on public.records;
create trigger records_cl_stamp before insert or update on public.records
  for each row execute function public.records_cl_stamp();


-- ---------------------------------------------------------------- Choose and Edit numbers
drop policy if exists config_cl_coord_insert on public.config;
create policy config_cl_coord_insert on public.config for insert to authenticated
  with check (
    key in ('clcover', 'clCountAdjust')
    and jsonb_typeof(value) = 'object'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );

drop policy if exists config_cl_coord_update on public.config;
create policy config_cl_coord_update on public.config for update to authenticated
  using (
    key in ('clcover', 'clCountAdjust')
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  )
  with check (
    key in ('clcover', 'clCountAdjust')
    and jsonb_typeof(value) = 'object'
    and (select public.app_role()) = 'cliniccoord'
    and (select public.app_page('clcounts'))
  );


-- Keep the definition (or the absence) of cl_count_adjust_guard and its
-- trigger for the rollback. A copy already marked as this file's version is
-- not kept, so a second run never stores this file's own text.
do $keep$
declare
  v_def text;
begin
  if to_regprocedure('public.cl_count_adjust_guard()') is null then
    insert into private.cl_coord_access_undo (kind, target, detail)
    values ('object', 'function public.cl_count_adjust_guard()', null)
    on conflict (kind, target) do nothing;
  else
    select p.prosrc into v_def from pg_proc p where p.oid = to_regprocedure('public.cl_count_adjust_guard()');
    if position('cl-coord-access-2026-12-28' in v_def) = 0 then
      insert into private.cl_coord_access_undo (kind, target, detail)
      values ('object', 'function public.cl_count_adjust_guard()',
              pg_get_functiondef('public.cl_count_adjust_guard()'::regprocedure))
      on conflict (kind, target) do nothing;
    end if;
  end if;
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.config'::regclass and t.tgname = 'config_cl_count_adjust' and not t.tgisinternal
  ) then
    insert into private.cl_coord_access_undo (kind, target, detail)
    values ('object', 'trigger config_cl_count_adjust', null)
    on conflict (kind, target) do nothing;
  end if;
end
$keep$;

-- Same number cleanup as before. The admin, or an unlocked clinic coordinator
-- who can open Monthly CL Counts, may save it. SQL with no session still can.
create or replace function public.cl_count_adjust_guard() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- cl-coord-access-2026-12-28
  if new.key is distinct from 'clCountAdjust' then
    return new;
  end if;
  if auth.uid() is not null and not exists (
    select 1 from public.profiles
     where user_id = auth.uid()
       and not coalesce(locked, false)
       and (role = 'admin' or (role = 'cliniccoord' and public.app_page('clcounts')))
  ) then
    raise exception 'Only the admin or the clinic coordinator can change the monthly CL counts.' using errcode = '42501';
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
end;
$$;

revoke all on function public.cl_count_adjust_guard() from public, anon, authenticated;

drop trigger if exists config_cl_count_adjust on public.config;
create trigger config_cl_count_adjust
  before insert or update of value on public.config
  for each row execute function public.cl_count_adjust_guard();


-- Older base schema only: active_pages_guard() also refuses clCountAdjust for
-- anyone but the admin. Leave that key to config_cl_count_adjust above.
do $apg$
declare
  v_def text;
begin
  select pg_get_triggerdef(t.oid) into v_def
    from pg_trigger t
   where t.tgrelid = 'public.config'::regclass
     and t.tgname = 'active_pages_guard'
     and not t.tgisinternal;
  if v_def is null or v_def ilike '%clCountAdjust%'
     or pg_get_functiondef(to_regprocedure('public.active_pages_guard()')) not ilike '%clCountAdjust%' then
    return;
  end if;
  insert into private.cl_coord_access_undo (kind, target, detail)
  values ('object', 'trigger active_pages_guard', v_def)
  on conflict (kind, target) do nothing;
  drop trigger active_pages_guard on public.config;
  create trigger active_pages_guard
    before insert or update of value on public.config
    for each row
    when (new.key is distinct from 'clCountAdjust')
    execute function public.active_pages_guard();
end
$apg$;


-- ---------------------------------------------------------------- saved page lists
-- A saved role list for cliniccoord that lacks clcounts gains it at the end.
do $access$
declare
  v_cur jsonb;
begin
  select c.value into v_cur from public.config c where c.key = 'access' for update;
  if v_cur is null
     or jsonb_typeof(v_cur) is distinct from 'object'
     or jsonb_typeof(v_cur -> 'cliniccoord') is distinct from 'array'
     or (v_cur -> 'cliniccoord') ? 'clcounts' then
    return;
  end if;
  update public.config
     set value = jsonb_set(v_cur, '{cliniccoord}', (v_cur -> 'cliniccoord') || '["clcounts"]'::jsonb)
   where key = 'access';
  insert into private.cl_coord_access_undo (kind, target)
  values ('access_list', 'cliniccoord')
  on conflict (kind, target) do nothing;
end
$access$;

-- A person's own page list (members.pages) when that person's accounts are
-- clinic coordinator accounts. A person who also has an account with another
-- role (other than admin, which ignores this list, or waiting) is left alone,
-- so no other role gains the page.
with target as (
  select m.id
    from public.members m
   where m.pages is not null
     and not ('clcounts' = any (m.pages))
     and exists (
       select 1 from public.profiles p
        where p.member_id = m.id and p.role = 'cliniccoord'
     )
     and not exists (
       select 1 from public.profiles p
        where p.member_id = m.id and p.role not in ('cliniccoord', 'admin', 'pending')
     )
), changed as (
  update public.members m
     set pages = m.pages || array['clcounts']
    from target t
   where m.id = t.id
  returning m.id
)
insert into private.cl_coord_access_undo (kind, target)
select 'member_pages', c.id from changed c
on conflict (kind, target) do nothing;

-- A shared member's saved pages override role defaults. Grant the missing
-- page to the coordinator profile alone. Explicit page removals still win.
with changed as (
  update public.profiles p
     set access_add = array_append(p.access_add, 'clcounts')
    from public.members m
   where p.role = 'cliniccoord' and p.member_id = m.id
     and m.pages is not null and not ('clcounts' = any(m.pages))
     and not ('clcounts' = any(p.access_add)) and not ('clcounts' = any(p.access_remove))
  returning p.user_id
)
insert into private.cl_coord_access_undo (kind, target)
select 'profile_page', user_id::text from changed
on conflict (kind, target) do nothing;

commit;
