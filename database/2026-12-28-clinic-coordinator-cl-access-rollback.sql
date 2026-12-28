-- Rolls back database/2026-12-28-clinic-coordinator-cl-access.sql.
-- Apply only with the owner's approval. Safe to run again. Pure ASCII.
-- Does not send email and does not change reminder, email, cron or
-- test-mode settings.
--
-- After this file the clinic coordinator is back to the month totals only:
--   * the records_cl_coord_* and config_cl_coord_* policies are dropped;
--   * records_cl_stamp() and its trigger are dropped;
--   * cl_count_adjust_guard() and its trigger go back to what was there
--     before (admin only), or are dropped when the migration created them;
--   * the active_pages_guard trigger, when the migration changed it, gets its
--     earlier definition back;
--   * 'clcounts' is removed from the saved config.access cliniccoord list and
--     from each members.pages list only where the migration added it.
-- CL case rows a clinic coordinator added stay in public.records. They are
-- ordinary approved CL rows: the admin sees and edits them, and they count.
--
-- private.cl_coord_access_undo is what the migration recorded. When it is
-- missing (a database built from database/dept/schema.sql after this change
-- has no earlier state to return to), the admin-only cl_count_adjust_guard()
-- below is used and no page list is changed.

begin;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

do $undo$
declare
  r record;
  v_have boolean := to_regclass('private.cl_coord_access_undo') is not null;
  v_src text;
  v_kept boolean := false;
  v_made_trigger boolean := false;
  v_restored boolean := false;
begin
  -- Saved page lists.
  if v_have then
    for r in select * from private.cl_coord_access_undo where kind = 'access_list' loop
      update public.config c
         set value = jsonb_set(c.value, array[r.target], coalesce((
               select jsonb_agg(e.value order by e.ordinality)
                 from jsonb_array_elements(c.value -> r.target) with ordinality e
                where e.value is distinct from '"clcounts"'::jsonb
             ), '[]'::jsonb))
       where c.key = 'access'
         and jsonb_typeof(c.value) = 'object'
         and jsonb_typeof(c.value -> r.target) = 'array';
    end loop;
    update public.profiles p
       set access_add = array_remove(p.access_add, 'clcounts')
      from private.cl_coord_access_undo u
     where u.kind = 'profile_page' and p.user_id::text = u.target and p.role = 'cliniccoord';
    update public.members m
       set pages = array_remove(m.pages, 'clcounts')
      from private.cl_coord_access_undo u
     where u.kind = 'member_pages'
       and u.target = m.id
       and m.pages is not null;
  end if;

  -- active_pages_guard trigger (older base schema only).
  if v_have then
    select u.detail into v_src
      from private.cl_coord_access_undo u
     where u.kind = 'object' and u.target = 'trigger active_pages_guard';
  end if;
  if coalesce(v_src, '') <> '' then
    drop trigger if exists active_pages_guard on public.config;
    execute v_src;
  elsif exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.config'::regclass and t.tgname = 'active_pages_guard'
       and not t.tgisinternal and pg_get_triggerdef(t.oid) ilike '%clCountAdjust%'
  ) and to_regprocedure('public.active_pages_guard()') is not null then
    drop trigger active_pages_guard on public.config;
    create trigger active_pages_guard
      before insert or update of value on public.config
      for each row execute function public.active_pages_guard();
  end if;

  -- cl_count_adjust_guard() and its trigger.
  v_src := null;
  v_kept := false;
  if v_have then
    select true, u.detail into v_kept, v_src
      from private.cl_coord_access_undo u
     where u.kind = 'object' and u.target = 'function public.cl_count_adjust_guard()';
    v_kept := coalesce(v_kept, false);
    select exists (
      select 1 from private.cl_coord_access_undo u
       where u.kind = 'object' and u.target = 'trigger config_cl_count_adjust' and u.detail is null
    ) into v_made_trigger;
  end if;
  if v_kept then
    if v_src is null then
      -- The migration created the function and its trigger.
      drop trigger if exists config_cl_count_adjust on public.config;
      drop function if exists public.cl_count_adjust_guard();
    else
      execute v_src;
      v_restored := true;
    end if;
  elsif to_regprocedure('public.cl_count_adjust_guard()') is not null
        and position('cl-coord-access-2026-12-28' in (
          select p.prosrc from pg_proc p where p.oid = to_regprocedure('public.cl_count_adjust_guard()')
        )) > 0 then
  -- No record of the earlier text: put back the admin-only check from
    -- database/dept/schema.sql before this change.
    execute $fn$
create or replace function public.cl_count_adjust_guard() returns trigger
language plpgsql
set search_path = public, pg_temp
as $body$
begin
  if new.key is distinct from 'clCountAdjust' then
    return new;
  end if;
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
end;
$body$;
$fn$;
    v_restored := true;
  end if;
  if v_restored then
    revoke all on function public.cl_count_adjust_guard() from public, anon, authenticated;
  end if;
  if v_made_trigger then
    drop trigger if exists config_cl_count_adjust on public.config;
  end if;
end
$undo$;

drop policy if exists config_cl_coord_insert on public.config;
drop policy if exists config_cl_coord_update on public.config;

drop policy if exists records_cl_coord_read on public.records;
drop policy if exists records_cl_coord_insert on public.records;
drop policy if exists records_cl_coord_update on public.records;
drop policy if exists records_cl_coord_delete on public.records;

drop trigger if exists records_cl_stamp on public.records;
drop function if exists public.records_cl_stamp();

drop table if exists private.cl_coord_access_undo;

commit;
